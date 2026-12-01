// Standalone PostgreSQL regression test for public.workspace_anthropic_user_profiles and
// public.claim_anthropic_user_profile_provisioning. Checks that:
// - anon and signed-in clients can't reach the table or the function, and the service role can,
// - only one caller gets the claim, so the gateway creates at most one Anthropic profile at a time,
// - a stale claim can be taken again, up to the attempt limit, and never once a profile is stored,
// - the table only holds well-formed uprof_ IDs, and an active row always has one.
// Install @electric-sql/pglite@0.5.8 in a temporary directory and set PGLITE_MODULE to its
// dist/index.js file URL. Run: node supabase/tests/anthropic-user-profiles.test.mjs
import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
const { PGlite } = await import(process.env.PGLITE_MODULE ?? '@electric-sql/pglite');

const read = (path) => readFile(new URL(path, import.meta.url), 'utf8');
const normalize = (sql) => sql.replace(/\r\n/g, '\n').trim();
const migrationName = (await readdir(new URL('../migrations/', import.meta.url))).find((name) => name.endsWith('_anthropic_user_profiles.sql'));
assert(migrationName, 'the anthropic_user_profiles migration exists');
const migration = await read(`../migrations/${migrationName}`);
const schemaFiles = [
  'public/tables/workspace_anthropic_user_profiles.sql',
  'public/functions/claim_anthropic_user_profile_provisioning.sql',
];
const manifest = JSON.parse(await read('../schemas/.pgdelta-export.json'));
for (const file of schemaFiles) {
  assert(normalize(migration).includes(normalize(await read(`../schemas/${file}`))), `${file} is in the migration`);
  assert(manifest.loadOrder.includes(file) && manifest.files.includes(file), `${file} is registered for the schema export`);
}
assert(!/\bdelete\s+from\b|\bdrop\s+(table|function)\b|\btruncate\b/i.test(migration), 'the migration deletes nothing');

const id = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const W1 = id(1);
const W2 = id(2);
const PROFILE = 'uprof_011CZkZCu8hGbp5mYRQgUmz9';

const db = new PGlite();
const rows = async (sql, params) => (await db.query(sql, params)).rows;
const one = async (sql, params) => (await rows(sql, params))[0];
const claim = async (workspace, staleAfter = '10 minutes', maxAttempts = 5) =>
  (await one('select public.claim_anthropic_user_profile_provisioning($1, $2::interval, $3) as claimed', [workspace, staleAfter, maxAttempts])).claimed;
const row = (workspace) => one('select * from public.workspace_anthropic_user_profiles where workspace_id = $1', [workspace]);

try {
  await db.exec(`
    set timezone = 'UTC';
    create role anon; create role authenticated; create role service_role bypassrls;
    create table public.workspaces (id uuid primary key);
    insert into public.workspaces values ('${W1}'), ('${W2}');
    create function public.set_updated_at_if_changed() returns trigger language plpgsql as $$
    begin
      if new is distinct from old then new.updated_at := now(); end if;
      return new;
    end $$;
    -- Supabase's default privileges grant new tables and functions to the API roles; the migration must take them away.
    alter default privileges in schema public grant all on tables to anon, authenticated, service_role;
    alter default privileges in schema public grant execute on functions to anon, authenticated, service_role;
    grant usage on schema public to anon, authenticated, service_role;
  `);
  await db.exec(migration);

  for (const role of ['anon', 'authenticated']) {
    await db.exec(`set role ${role}`);
    await assert.rejects(db.query('select * from public.workspace_anthropic_user_profiles'), /permission denied/, `${role} can't read the table`);
    await assert.rejects(claim(W1), /permission denied/, `${role} can't claim`);
    await db.exec('reset role');
  }
  const rls = await one(`select relrowsecurity from pg_class where oid = 'public.workspace_anthropic_user_profiles'::regclass`);
  assert.equal(rls.relrowsecurity, true, 'RLS is on');

  await db.exec('set role service_role');
  // The first caller gets the claim; a second one, while it is fresh, does not.
  assert.equal(await claim(W1), true, 'the first caller claims');
  assert.equal(await claim(W1), false, 'a fresh claim is not taken twice');
  let current = await row(W1);
  assert.equal(current.status, 'pending');
  assert.equal(current.attempts, 1);
  assert.equal(current.enforcement_status, 'unrestricted');
  assert.deepEqual(current.enforcement_actions, []);

  // A failed attempt is retried once the claim is stale, and stops at the attempt limit.
  await db.query(`update public.workspace_anthropic_user_profiles set status = 'failed', last_error = 'boom' where workspace_id = $1`, [W1]);
  assert.equal(await claim(W1), false, 'a failed claim waits until it is stale');
  assert.equal(await claim(W1, '0 seconds'), true, 'a stale claim is taken again');
  current = await row(W1);
  assert.equal(current.status, 'pending');
  assert.equal(current.attempts, 2);
  assert.equal(await claim(W1, '0 seconds', 2), false, 'no claim past the attempt limit');

  // Once the profile is stored nothing can claim it again.
  await db.query(`update public.workspace_anthropic_user_profiles set profile_id = $2, status = 'active', last_error = null where workspace_id = $1`, [W1, PROFILE]);
  assert.equal(await claim(W1, '0 seconds', 100), false, 'a stored profile is never re-created');
  assert.equal((await row(W1)).attempts, 2);

  // Shape checks.
  assert.equal(await claim(W2), true, 'another workspace claims independently');
  await assert.rejects(
    db.query(`update public.workspace_anthropic_user_profiles set status = 'active' where workspace_id = $1`, [W2]),
    /workspace_anthropic_user_profiles_status_check/,
    'an active row needs a profile',
  );
  await assert.rejects(
    db.query(`update public.workspace_anthropic_user_profiles set profile_id = 'not-a-profile', status = 'active' where workspace_id = $1`, [W2]),
    /workspace_anthropic_user_profiles_profile_id_check/,
    'only uprof_ IDs are stored',
  );
  await assert.rejects(
    db.query(`update public.workspace_anthropic_user_profiles set profile_id = $2, status = 'active' where workspace_id = $1`, [W2, PROFILE]),
    /workspace_anthropic_user_profiles_profile_id_key/,
    'a profile belongs to one workspace',
  );
  await assert.rejects(
    db.query(`update public.workspace_anthropic_user_profiles set enforcement_actions = '{}'::jsonb where workspace_id = $1`, [W1]),
    /workspace_anthropic_user_profiles_actions_check/,
    'enforcement_actions is an array',
  );
  await db.exec('reset role');

  // Deleting a workspace removes its row.
  await db.query('delete from public.workspaces where id = $1', [W1]);
  assert.equal(await row(W1), undefined, 'the row goes with its workspace');

  console.log('anthropic-user-profiles: ok');
} finally {
  await db.close();
}
