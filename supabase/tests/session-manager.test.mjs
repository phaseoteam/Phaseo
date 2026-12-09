// Sessions page: recording the browser behind each session, listing sessions, signing out one or
// all others, and the "new sign-in" email.
// Run: node supabase/tests/session-manager.test.mjs
// (set PGLITE_MODULE to a pglite dist/index.js file URL when it is not installed here).
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const { PGlite } = await import(process.env.PGLITE_MODULE ?? '@electric-sql/pglite');

const read = (path) => readFile(new URL(path, import.meta.url), 'utf8').then((text) => text.replace(/\r\n/g, '\n'));
const purchaseMigration = await read('../migrations/20261209121000_purchase_step_up.sql');
const migration = await read('../migrations/20261209180857_session_manager.sql');
const schema = (path) => read(`../schemas/${path}`).then((text) => text.trimEnd());

// The migration carries each declarative definition verbatim, and the manifest lists them.
const paths = [
  'private/tables/session_devices.sql',
  'public/functions/session_device_seen.sql',
  'public/functions/list_user_sessions.sql',
  'public/functions/revoke_user_sessions.sql',
];
for (const path of paths) assert.ok(migration.includes(await schema(path)), `migration includes ${path}`);
const manifest = JSON.parse(await readFile(new URL('../schemas/.pgdelta-export.json', import.meta.url), 'utf8'));
for (const list of ['loadOrder', 'files']) for (const path of paths) assert.ok(manifest[list].includes(path), `manifest ${list} lists ${path}`);
assert.doesNotMatch(migration.replace(/\$function\$[\s\S]*?\$function\$/g, ''), /\b(DROP|TRUNCATE|DELETE FROM)\b/i);

const db = new PGlite();
const one = async (sql, params = []) => (await db.query(sql, params)).rows[0];
const USER = '11111111-1111-1111-1111-111111111111';
const OTHER = '22222222-2222-2222-2222-222222222222';
const S_OLD = '33333333-3333-3333-3333-333333333333';
const S_NEW = '44444444-4444-4444-4444-444444444444';
const S_OTHER = '55555555-5555-5555-5555-555555555555';
const S_EXPIRED = '66666666-6666-6666-6666-666666666666';
const hash = (c) => c.repeat(64);

try {
  await db.exec(`
    create role anon; create role authenticated; create role service_role;
    create schema if not exists private; create schema auth;
    create type auth.aal_level as enum ('aal1', 'aal2', 'aal3');
    create table auth.users (id uuid primary key, created_at timestamptz not null default now(), email text, email_change_sent_at timestamptz, recovery_sent_at timestamptz);
    create table auth.sessions (id uuid primary key, user_id uuid not null, created_at timestamptz not null default now(), updated_at timestamptz, refreshed_at timestamp, aal auth.aal_level, not_after timestamptz);
    create table auth.refresh_tokens (id bigserial primary key, session_id uuid references auth.sessions(id) on delete cascade);
    create table auth.mfa_amr_claims (id uuid primary key default gen_random_uuid(), session_id uuid not null, authentication_method text not null, created_at timestamptz not null default now());
    create type auth.factor_type as enum ('totp', 'webauthn', 'phone');
    create type auth.factor_status as enum ('unverified', 'verified');
    create table auth.mfa_factors (id uuid primary key default gen_random_uuid(), user_id uuid not null, factor_type auth.factor_type not null, status auth.factor_status not null, created_at timestamptz not null default now());
    create table auth.audit_log_entries (id uuid primary key default gen_random_uuid(), payload json, created_at timestamptz, ip_address varchar(64) not null default '');
    create table public.workspaces (id uuid primary key);
    create table public.users (user_id uuid primary key, display_time_zone text);
    create table public.credit_ledger (id uuid primary key default gen_random_uuid(), workspace_id uuid, event_time timestamptz, kind text, amount_nanos bigint, status text);
    create table public.v2_private_usage_daily (usage_date date, workspace_id uuid);
    create table public.email_outbox (id uuid primary key default gen_random_uuid(), kind text not null, template text not null default 'generic', to_email text not null, user_id uuid, payload jsonb not null default '{}', dedupe_key text, sent_at timestamptz);
    create unique index email_outbox_dedupe_key_unique on public.email_outbox (dedupe_key);
  `);
  await db.exec(purchaseMigration);
  await db.exec(migration);

  await db.exec(`
    insert into auth.users (id, email) values ('${USER}', 'me@example.com'), ('${OTHER}', 'other@example.com');
    insert into auth.sessions (id, user_id, created_at, refreshed_at, aal) values
      ('${S_OLD}', '${USER}', now() - interval '30 days', (now() - interval '2 days') at time zone 'UTC', 'aal1'),
      ('${S_NEW}', '${USER}', now() - interval '5 minutes', (now() - interval '1 minute') at time zone 'UTC', 'aal2'),
      ('${S_OTHER}', '${OTHER}', now() - interval '1 day', null, 'aal1');
    insert into auth.sessions (id, user_id, created_at, not_after) values ('${S_EXPIRED}', '${USER}', now() - interval '60 days', now() - interval '1 day');
    insert into auth.refresh_tokens (session_id) values ('${S_OLD}'), ('${S_NEW}'), ('${S_OTHER}');
  `);

  const seen = async (session, device, user = USER, ua = 'Chrome/Windows', country = 'GB', city = 'London') => (await one(
    `select public.session_device_seen($1, $2, $3, $4, $5, $6, 'Europe/London') as r`, [user, session, device, ua, country, city])).r;
  const emails = async () => (await db.query(`select to_email, payload from public.email_outbox where kind = 'security_new_sign_in'`)).rows;

  // The first browser on record: recorded, never a "new sign-in" (nothing to compare with).
  assert.deepEqual(await seen(S_OLD, hash('a')), { recorded: true, new_device: false });
  assert.equal((await emails()).length, 0);
  // A session that isn't this person's is not recorded.
  assert.deepEqual(await seen(S_OTHER, hash('b')), { recorded: false, new_device: false });
  // Make the first browser an hour old, then a new browser signs in (a session from 5 minutes ago).
  await db.exec(`update private.account_devices set first_seen_at = now() - interval '2 days' where device_hash = '${hash('a')}'`);
  assert.deepEqual(await seen(S_NEW, hash('b'), USER, 'Safari/macOS', 'FR', 'Paris'), { recorded: true, new_device: true });
  assert.deepEqual((await emails()).map((e) => [e.to_email, e.payload.device, e.payload.country, e.payload.city]), [['me@example.com', 'Safari/macOS', 'FR', 'Paris']]);
  // Seen again: no second email. A known browser in an old session: none either.
  assert.deepEqual(await seen(S_NEW, hash('b'), USER, 'Safari/macOS', 'FR', 'Paris'), { recorded: true, new_device: false });
  await seen(S_OLD, hash('a'));
  assert.equal((await emails()).length, 1);
  // The same session claiming yet another new device id: still one email.
  assert.equal((await seen(S_NEW, hash('d'), USER, 'Edge/Windows', 'ES', 'Madrid')).new_device, false);
  assert.equal((await emails()).length, 1, 'one email per session');
  // A browser never seen before, in a session older than an hour (signed in before this shipped),
  // on its first record: no email.
  const S_PRE = '77777777-7777-7777-7777-777777777777';
  await db.exec(`insert into auth.sessions (id, user_id, created_at) values ('${S_PRE}', '${USER}', now() - interval '3 hours')`);
  assert.deepEqual(await seen(S_PRE, hash('c')), { recorded: true, new_device: false });
  assert.equal((await emails()).length, 1);
  await db.exec(`delete from auth.sessions where id = '${S_PRE}'`);
  await assert.rejects(seen(S_NEW, 'not-a-hash'), /invalid_device/);

  // The list: this person's live sessions, most recently active first, with their browsers.
  const list = (await one(`select public.list_user_sessions('${USER}') as l`)).l;
  assert.deepEqual(list.map((s) => s.id), [S_NEW, S_OLD], 'expired sessions and other people\'s are left out');
  assert.equal(list[0].ua_family, 'Edge/Windows');
  assert.equal(list[0].city, 'Madrid');
  assert.equal(list[0].aal, 'aal2');

  // Sign out of one session: never the one in use, never someone else's.
  assert.equal((await one(`select public.revoke_user_sessions('${USER}', '${S_NEW}', '${S_NEW}') as n`)).n, 0, 'not the current session');
  assert.equal((await one(`select public.revoke_user_sessions('${USER}', '${S_NEW}', '${S_OTHER}') as n`)).n, 0, 'not another person\'s');
  assert.equal((await one(`select public.revoke_user_sessions('${USER}', '${S_NEW}', '${S_OLD}') as n`)).n, 1);
  assert.equal((await one(`select count(*)::int as n from auth.refresh_tokens where session_id = '${S_OLD}'`)).n, 0, 'its refresh tokens go with it');
  assert.equal((await one(`select count(*)::int as n from private.session_devices where session_id = '${S_OLD}'`)).n, 0);
  // Sign out of all others: keeps the current one and the other person's.
  assert.equal((await one(`select public.revoke_user_sessions('${USER}', '${S_NEW}') as n`)).n, 1, 'the expired one');
  assert.deepEqual((await db.query(`select id from auth.sessions order by id`)).rows.map((r) => r.id), [S_NEW, S_OTHER]);

  // Service role only.
  for (const fn of ['session_device_seen(uuid, uuid, text, text, text, text, text)', 'list_user_sessions(uuid)', 'revoke_user_sessions(uuid, uuid, uuid)']) {
    for (const role of ['anon', 'authenticated']) {
      assert.equal((await one(`select has_function_privilege('${role}', 'public.${fn}', 'execute') as p`)).p, false, `${role} cannot run ${fn}`);
    }
    assert.equal((await one(`select has_function_privilege('service_role', 'public.${fn}', 'execute') as p`)).p, true);
  }
  assert.equal((await one(`select relrowsecurity as r from pg_class where oid = 'private.session_devices'::regclass`)).r, true);
  console.log('session-manager: ok');
} finally {
  await db.close();
}
