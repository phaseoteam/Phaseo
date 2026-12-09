// "Confirm it's you" before sensitive actions: settings, workspace policy, action codes, and
// Auto Top-Up needing two-factor sign-in.
// Run: node supabase/tests/step-up-actions.test.mjs
// (set PGLITE_MODULE to a pglite dist/index.js file URL when it is not installed here).
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const { PGlite } = await import(process.env.PGLITE_MODULE ?? '@electric-sql/pglite');

const read = (path) => readFile(new URL(path, import.meta.url), 'utf8').then((text) => text.replace(/\r\n/g, '\n'));
const previous = await read('../migrations/20261209121000_purchase_step_up.sql');
const migration = await read('../migrations/20261209214849_step_up_actions.sql');
const schema = (path) => read(`../schemas/${path}`).then((text) => text.trimEnd());

// The migration carries every declarative definition it adds or replaces, verbatim, and the manifest lists them.
const paths = [
  'private/tables/step_up_preferences.sql',
  'private/tables/workspace_step_up_policies.sql',
  'public/functions/step_up_settings_get.sql',
  'public/functions/step_up_settings_set.sql',
  'public/functions/step_up_policy_set.sql',
  'public/functions/step_up_required.sql',
  'public/functions/update_workspace_auto_top_up.sql',
  'public/functions/step_up_session_confirmed.sql',
  'private/functions/enqueue_authenticator_added_email.sql',
  'auth/tables/mfa_factors.sql',
  'public/functions/approve_workspace_join_request.sql',
];
for (const path of paths) assert.ok(migration.includes(await schema(path)), `migration includes ${path}`);
const manifest = JSON.parse(await readFile(new URL('../schemas/.pgdelta-export.json', import.meta.url), 'utf8'));
for (const list of ['loadOrder', 'files']) for (const path of paths) assert.ok(manifest[list].includes(path), `manifest ${list} lists ${path}`);
// The widened purpose checks match the table definitions, and the earlier migration plus these
// changes give the declarative tables.
for (const table of ['step_up_challenges', 'step_up_grants']) {
  const definition = await schema(`private/tables/${table}.sql`);
  const check = definition.match(new RegExp(`CONSTRAINT "${table}_purpose_check" CHECK \\(.*\\)(?=,?\\n)`))[0];
  assert.ok(migration.includes(`ADD ${check};`), `migration widens ${table}`);
  const before = definition.replace(check, `CONSTRAINT "${table}_purpose_check" CHECK ((purpose = 'purchase'::text))`);
  assert.ok(previous.includes(before.split('\n\nCOMMENT')[0]), `${table} otherwise as created`);
}
assert.doesNotMatch(migration.replace(/\$function\$[\s\S]*?\$function\$/g, '').replace(/DROP CONSTRAINT "step_up_(challenges|grants)_purpose_check"/g, ''), /\b(DROP|TRUNCATE|DELETE FROM)\b/i);

const db = new PGlite();
const one = async (sql, params = []) => (await db.query(sql, params)).rows[0];
const rejects = async (sql, pattern) => assert.rejects(db.exec(sql), pattern);
const OWNER = '11111111-1111-1111-1111-111111111111';
const MEMBER = '22222222-2222-2222-2222-222222222222';
const WS = '33333333-3333-3333-3333-333333333333';
const OTHER_WS = '66666666-6666-6666-6666-666666666666';
const SESSION = '44444444-4444-4444-4444-444444444444';

try {
  await db.exec(`
    create role anon; create role authenticated; create role service_role;
    create schema if not exists private; create schema auth;
    create table auth.users (id uuid primary key, created_at timestamptz not null default now(), email text, email_change_sent_at timestamptz, recovery_sent_at timestamptz);
    create table public.email_outbox (id uuid primary key default gen_random_uuid(), kind text not null, template text not null default 'generic', to_email text not null, user_id uuid, payload jsonb not null default '{}', dedupe_key text, sent_at timestamptz);
    create unique index email_outbox_dedupe_key_unique on public.email_outbox (dedupe_key);
    create table auth.sessions (id uuid primary key, user_id uuid not null, created_at timestamptz not null default now());
    create type auth.factor_type as enum ('totp', 'webauthn', 'phone');
    create type auth.factor_status as enum ('unverified', 'verified');
    create table auth.mfa_factors (id uuid primary key default gen_random_uuid(), user_id uuid not null, factor_type auth.factor_type not null, status auth.factor_status not null, friendly_name text, created_at timestamptz not null default now());
    create table auth.audit_log_entries (id uuid primary key default gen_random_uuid(), payload json, created_at timestamptz, ip_address varchar(64) not null default '');
    create type public.workspace_role as enum ('owner', 'admin', 'member');
    create table public.workspaces (id uuid primary key, owner_user_id uuid);
    create table public.workspace_members (workspace_id uuid, user_id uuid, role public.workspace_role not null, constraint workspace_members_pkey primary key (workspace_id, user_id));
    create function auth.jwt() returns jsonb language sql stable as $$ select nullif(current_setting('request.jwt.claims', true), '')::jsonb $$;
    create function auth.uid() returns uuid language sql stable as $$ select nullif(auth.jwt()->>'sub', '')::uuid $$;
    create type public.join_request_status as enum ('pending', 'approved', 'rejected');
    create table public.workspace_join_requests (id uuid primary key, workspace_id uuid, requester_user_id uuid, invite_id uuid, status public.join_request_status not null default 'pending', decided_by uuid, decided_at timestamptz);
    create function public.mfa_satisfied() returns boolean language sql as $$ select true $$;
    create function public.request_is_oauth_client() returns boolean language sql as $$ select false $$;
    create function public.is_workspace_admin(uuid) returns boolean language sql as $$ select true $$;
    create table public.users (user_id uuid primary key, display_time_zone text);
    create table public.credit_ledger (id uuid primary key default gen_random_uuid(), workspace_id uuid, event_time timestamptz, kind text, amount_nanos bigint, status text);
    create table public.v2_private_usage_daily (usage_date date, workspace_id uuid);
    create table public.wallets (workspace_id uuid primary key, auto_top_up_enabled boolean default false, low_balance_threshold bigint default 0, auto_top_up_amount bigint default 0, auto_top_up_account_id text, updated_at timestamptz);
    create table public.workspace_audit_events (id uuid primary key default gen_random_uuid(), workspace_id uuid, actor_user_id uuid, action text, target_type text, target_id text, metadata jsonb, request_id text);
  `);
  await db.exec(previous);
  await db.exec(migration);

  await db.exec(`
    insert into auth.users (id) values ('${OWNER}'), ('${MEMBER}');
    insert into public.workspaces values ('${WS}', '${OWNER}'), ('${OTHER_WS}', '${MEMBER}');
    insert into public.workspace_members values ('${WS}', '${OWNER}', 'owner'), ('${WS}', '${MEMBER}', 'admin');
    insert into public.wallets (workspace_id) values ('${WS}');
  `);

  // Nothing chosen: nothing beyond the purchase risk score is asked.
  assert.equal((await one(`select public.step_up_required('${MEMBER}', '${WS}', 'api_keys') as r`)).r, false);
  assert.deepEqual((await one(`select public.step_up_settings_get('${MEMBER}', '${WS}') as s`)).s, { personal: [], workspace: [], is_owner: false });

  // A person's own choices, de-duplicated and sorted; unknown actions are refused.
  assert.deepEqual((await one(`select public.step_up_settings_set('${MEMBER}', array['deletions', 'api_keys', 'api_keys']) as a`)).a, ['api_keys', 'deletions']);
  assert.equal((await one(`select public.step_up_required('${MEMBER}', '${WS}', 'api_keys') as r`)).r, true);
  assert.equal((await one(`select public.step_up_required('${MEMBER}', '${WS}', 'members') as r`)).r, false);
  await rejects(`select public.step_up_settings_set('${MEMBER}', array['everything'])`, /step_up_preferences_actions_check/);
  assert.deepEqual((await one(`select public.step_up_settings_set('${MEMBER}', '{}') as a`)).a, []);

  // Only the owner sets the workspace policy, which then applies to every member.
  await rejects(`select public.step_up_policy_set('${MEMBER}', '${WS}', array['members'])`, /not_owner/);
  assert.deepEqual((await one(`select public.step_up_policy_set('${OWNER}', '${WS}', array['members', 'purchases']) as a`)).a, ['members', 'purchases']);
  assert.equal((await one(`select public.step_up_required('${MEMBER}', '${WS}', 'members') as r`)).r, true);
  assert.equal((await one(`select public.step_up_required('${MEMBER}', '${OTHER_WS}', 'members') as r`)).r, false);
  assert.deepEqual((await one(`select public.step_up_settings_get('${OWNER}', '${WS}') as s`)).s, { personal: [], workspace: ['members', 'purchases'], is_owner: true });
  // An owner by membership role counts too.
  await db.exec(`update public.workspaces set owner_user_id = null where id = '${WS}'`);
  assert.deepEqual((await one(`select public.step_up_policy_set('${OWNER}', '${WS}', array['members']) as a`)).a, ['members']);

  // Email codes and grants for actions.
  const started = (await one(`select public.step_up_email_start('${MEMBER}', '${SESSION}', 'action', null, '${'a'.repeat(64)}') as s`)).s;
  assert.equal(started.status, 'ok');
  assert.equal((await one(`select public.step_up_email_verify('${MEMBER}', '${SESSION}', '${started.challenge_id}', '${'a'.repeat(64)}') as s`)).s, 'ok');
  assert.equal((await one(`select public.step_up_grant_active('${MEMBER}', '${SESSION}', 'action', null) as g`)).g, true);
  assert.equal((await one(`select public.step_up_grant_active('${MEMBER}', '${SESSION}', 'purchase', null) as g`)).g, false);
  await rejects(`select public.step_up_email_start('${MEMBER}', '${OTHER_WS}', 'anything', null, '${'b'.repeat(64)}')`, /purpose_check/);

  // Confirmed in this session? An authenticator code in the token's sign-in methods (last 10
  // minutes), or, without an authenticator, an emailed code's grant for this session.
  const now = Math.floor(Date.now() / 1000);
  const as = async (claims) => db.query(`select set_config('request.jwt.claims', $1, false)`, [JSON.stringify(claims)]);
  const confirmedNow = async () => (await one('select public.step_up_session_confirmed() as c')).c;
  await as({ sub: MEMBER, session_id: SESSION });
  assert.equal(await confirmedNow(), true, 'email grant for this session');
  await as({ sub: MEMBER, session_id: OWNER });
  assert.equal(await confirmedNow(), false, 'another session');
  await db.exec(`insert into auth.mfa_factors (user_id, factor_type, status, created_at) values ('${OWNER}', 'totp', 'verified', now() - interval '30 days')`);
  await as({ sub: OWNER, session_id: SESSION, amr: [{ method: 'totp', timestamp: now - 60 }] });
  assert.equal(await confirmedNow(), true, 'recent authenticator code');
  await as({ sub: OWNER, session_id: SESSION, amr: [{ method: 'password', timestamp: now }, { method: 'totp', timestamp: now - 1200 }] });
  assert.equal(await confirmedNow(), false, 'old authenticator code');

  // Approving a join request is a members change, checked in the function too.
  const JOINER = '55555555-5555-5555-5555-555555555555';
  const approve = async (id) => db.query(`select * from public.approve_workspace_join_request('${id}')`);
  await db.exec(`insert into public.workspace_join_requests (id, workspace_id, requester_user_id) values ('${JOINER}', '${WS}', '${JOINER}')`);
  await as({ sub: MEMBER, session_id: OWNER });
  await assert.rejects(approve(JOINER), /step_up_required/, 'workspace asks before members changes');
  await as({ sub: MEMBER, session_id: SESSION });
  assert.equal((await approve(JOINER)).rows[0].requester_user_id, JOINER, 'goes ahead once confirmed');
  // With an authenticator, the email grant no longer counts.
  // A new authenticator (under a day old) can't confirm yet: the email grant still does.
  await db.exec(`insert into auth.mfa_factors (user_id, factor_type, status) values ('${MEMBER}', 'totp', 'verified')`);
  assert.equal(await confirmedNow(), true, 'new authenticator: email grant still counts');
  await as({ sub: MEMBER, session_id: SESSION, amr: [{ method: 'totp', timestamp: now - 30 }] });
  assert.equal(await confirmedNow(), true, 'email grant, whatever the token says');
  await as({ sub: MEMBER, session_id: OWNER, amr: [{ method: 'totp', timestamp: now - 30 }] });
  assert.equal(await confirmedNow(), false, 'a code from an authenticator added today does not count');
  // Once it is a day old, it confirms and the email grant no longer does.
  await db.exec(`update auth.mfa_factors set created_at = now() - interval '2 days' where user_id = '${MEMBER}'`);
  assert.equal(await confirmedNow(), true, 'day-old authenticator code');
  await as({ sub: MEMBER, session_id: SESSION });
  assert.equal(await confirmedNow(), false, 'email grant does not count once the authenticator can confirm');
  await db.query(`select set_config('request.jwt.claims', '', false)`);

  // Auto Top-Up: on only with two-factor sign-in, whatever the old bypass says; off always.
  const autoTopUp = (enabled, mfa, phrase = null) =>
    `select * from public.update_workspace_auto_top_up('${WS}', ${enabled}, 0, 10000000000, 'pm_1', ${mfa}, ${phrase !== null}, ${phrase === null ? 'null' : `'${phrase}'`}, '${OWNER}', null)`;
  await rejects(autoTopUp(true, false), /mfa_required/);
  await rejects(autoTopUp(true, false, 'I ACCEPT THE RISK'), /mfa_required/);
  assert.equal((await one(autoTopUp(true, true))).auto_top_up_enabled, true);
  // Changing it while on needs it too.
  await rejects(autoTopUp(true, false), /mfa_required/);
  assert.equal((await one(autoTopUp(false, false))).auto_top_up_enabled, false);
  assert.equal((await one(`select count(*)::int as n from public.workspace_audit_events`)).n, 0);

  // Service role only.
  for (const fn of ['step_up_settings_get(uuid, uuid)', 'step_up_settings_set(uuid, text[])', 'step_up_policy_set(uuid, uuid, text[])', 'step_up_required(uuid, uuid, text)', 'step_up_session_confirmed()']) {
    for (const role of ['anon', 'authenticated']) {
      assert.equal((await one(`select has_function_privilege('${role}', 'public.${fn}', 'execute') as p`)).p, false, `${role} cannot run ${fn}`);
    }
    assert.equal((await one(`select has_function_privilege('service_role', 'public.${fn}', 'execute') as p`)).p, true);
  }
  for (const table of ['step_up_preferences', 'workspace_step_up_policies']) {
    assert.equal((await one(`select relrowsecurity as r from pg_class where oid = 'private.${table}'::regclass`)).r, true);
  }
  // Adding an authenticator queues one email (on verification, not on enrolment), and never blocks it.
  await db.exec(`update auth.users set email = 'owner@example.com' where id = '${OWNER}'`);
  const outbox = async () => (await db.query(`select kind, to_email, payload->>'factor_name' as name from public.email_outbox where kind = 'security_authenticator_added'`)).rows;
  const before = (await outbox()).length;
  const factor = (await one(`insert into auth.mfa_factors (user_id, factor_type, status, friendly_name) values ('${OWNER}', 'totp', 'unverified', 'Work phone') returning id`)).id;
  assert.equal((await outbox()).length, before, 'nothing while unverified');
  await db.exec(`update auth.mfa_factors set status = 'verified' where id = '${factor}'`);
  await db.exec(`update auth.mfa_factors set friendly_name = 'Renamed', status = 'verified' where id = '${factor}'`);
  const queued = (await outbox()).slice(before);
  assert.deepEqual(queued, [{ kind: 'security_authenticator_added', to_email: 'owner@example.com', name: 'Work phone' }], 'one email per authenticator');
  // With the outbox gone, adding an authenticator still works (the email is skipped, with a warning).
  await db.exec(`alter table public.email_outbox rename to email_outbox_gone`);
  await db.exec(`insert into auth.mfa_factors (user_id, factor_type, status) values ('${OWNER}', 'totp', 'verified')`);
  await db.exec(`alter table public.email_outbox_gone rename to email_outbox`);

  console.log('step-up actions: ok');
} finally {
  await db.close();
}
