// Purchase risk features, device record and "Confirm it's you" email codes.
// Run: node supabase/tests/purchase-step-up.test.mjs
// (set PGLITE_MODULE to a pglite dist/index.js file URL when it is not installed here).
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const { PGlite } = await import(process.env.PGLITE_MODULE ?? '@electric-sql/pglite');

const migration = (await readFile(new URL('../migrations/20261209213143_purchase_step_up.sql', import.meta.url), 'utf8')).replace(/\r\n/g, '\n');
const schema = (path) => readFile(new URL(`../schemas/${path}`, import.meta.url), 'utf8').then((text) => text.replace(/\r\n/g, '\n').trimEnd());

// The migration carries every declarative definition it adds, verbatim, and the manifest lists them.
// (step_up_challenges and step_up_grants are checked by step-up-actions.test.mjs: 20261209214849
// widened their purpose check.)
const paths = [
  'private/tables/purchase_risk_assessments.sql',
  'private/tables/account_devices.sql',
  'public/functions/account_device_seen.sql',
  'public/functions/purchase_risk_features.sql',
  'public/functions/purchase_risk_record.sql',
  'public/functions/purchase_risk_confirm.sql',
  'public/functions/step_up_email_start.sql',
  'public/functions/step_up_email_verify.sql',
  'public/functions/step_up_grant_active.sql',
];
for (const path of paths) assert.ok(migration.includes(await schema(path)), `migration includes ${path}`);
const manifest = JSON.parse(await readFile(new URL('../schemas/.pgdelta-export.json', import.meta.url), 'utf8'));
for (const list of ['loadOrder', 'files']) for (const path of paths) assert.ok(manifest[list].includes(path), `manifest ${list} lists ${path}`);
assert.doesNotMatch(migration.replace(/\$function\$[\s\S]*?\$function\$/g, ''), /\b(DROP|TRUNCATE|DELETE FROM)\b/i);

const db = new PGlite();
const one = async (sql, params = []) => (await db.query(sql, params)).rows[0];
const USER = '11111111-1111-1111-1111-111111111111';
const OTHER = '22222222-2222-2222-2222-222222222222';
const WS = '33333333-3333-3333-3333-333333333333';
const SESSION = '44444444-4444-4444-4444-444444444444';
const SESSION_2 = '55555555-5555-5555-5555-555555555555';
const LONG_SESSION = '77777777-7777-7777-7777-777777777777';
const hash = (c) => c.repeat(64);

try {
  await db.exec(`
    create role anon; create role authenticated; create role service_role;
    create schema if not exists private; create schema auth;
    create table auth.users (id uuid primary key, created_at timestamptz not null default now(), email_change_sent_at timestamptz, recovery_sent_at timestamptz);
    create table auth.sessions (id uuid primary key, user_id uuid not null, created_at timestamptz not null default now());
    create table auth.mfa_amr_claims (id uuid primary key default gen_random_uuid(), session_id uuid not null, authentication_method text not null, created_at timestamptz not null default now());
    create type auth.factor_type as enum ('totp', 'webauthn', 'phone');
    create type auth.factor_status as enum ('unverified', 'verified');
    create table auth.mfa_factors (id uuid primary key default gen_random_uuid(), user_id uuid not null, factor_type auth.factor_type not null, status auth.factor_status not null, created_at timestamptz not null default now());
    create table auth.audit_log_entries (id uuid primary key default gen_random_uuid(), payload json, created_at timestamptz, ip_address varchar(64) not null default '');
    create table public.workspaces (id uuid primary key);
    create table public.keys (id uuid primary key default gen_random_uuid(), workspace_id uuid, created_at timestamptz not null default now());
    create table public.management_keys (id uuid primary key default gen_random_uuid(), workspace_id uuid, created_at timestamptz not null default now());
    create table public.workspace_members (workspace_id uuid, user_id uuid, joined_at timestamptz not null default now());
    create table public.users (user_id uuid primary key, display_time_zone text);
    create table public.credit_ledger (id uuid primary key default gen_random_uuid(), workspace_id uuid, event_time timestamptz, kind text, amount_nanos bigint, status text);
    create table public.v2_private_usage_daily (usage_date date, workspace_id uuid);
  `);
  await db.exec(migration);

  await db.exec(`
    insert into auth.users (id, created_at) values ('${USER}', now() - interval '200 days'), ('${OTHER}', now());
    insert into auth.sessions (id, user_id, created_at) values ('${SESSION}', '${USER}', now() - interval '5 minutes'), ('${SESSION_2}', '${USER}', now());
    insert into public.workspaces values ('${WS}');
    insert into public.users values ('${USER}', 'Europe/London');
    insert into auth.mfa_factors (user_id, factor_type, status) values ('${USER}', 'totp', 'unverified');
    insert into auth.audit_log_entries (payload, created_at) values
      (json_build_object('actor_id', '${USER}', 'action', 'login'), now() - interval '40 days'),
      (json_build_object('actor_id', '${USER}', 'action', 'token_refreshed'), now() - interval '2 minutes'),
      (json_build_object('actor_id', '${OTHER}', 'action', 'login'), now() - interval '1 day');
    insert into public.credit_ledger (workspace_id, event_time, kind, amount_nanos, status) values
      ('${WS}', now() - interval '30 days', 'top_up', 20000000000, 'Paid'),
      ('${WS}', now() - interval '60 days', 'top_up', 10000000000, 'Paid'),
      ('${WS}', now() - interval '2 hours', 'auto_top_up', 5000000000, 'Paid'),
      ('${WS}', now() - interval '1 hour', 'top_up', 999000000000, 'Processing'),
      ('${WS}', now() - interval '1 hour', 'usage', -1000000000, 'Paid');
    insert into public.v2_private_usage_daily values (current_date - 45, '${WS}');
  `);

  // Devices: first sight is kept, the rest follows the latest visit; bad input is refused.
  await db.exec(`select public.account_device_seen('${USER}', '${hash('a')}', 'Chrome/Windows', 'GB', 'Europe/London')`);
  await db.exec(`update private.account_devices set first_seen_at = now() - interval '90 days', last_seen_at = now() - interval '3 days'`);
  await db.exec(`select public.account_device_seen('${USER}', '${hash('a')}', null, 'FR', null)`);
  const device = await one(`select * from private.account_devices where device_hash = '${hash('a')}'`);
  assert.equal(device.ua_family, 'Chrome/Windows');
  assert.equal(device.ip_country, 'FR');
  assert.ok(Date.now() - new Date(device.first_seen_at).getTime() > 80 * 86400000, 'first sight kept');
  assert.ok(Date.now() - new Date(device.last_seen_at).getTime() < 60000, 'last sight updated');
  await assert.rejects(db.exec(`select public.account_device_seen('${USER}', 'not-a-hash', null, null, null)`), /invalid_device/);
  await db.exec(`select public.account_device_seen('${USER}', '${hash('b')}', 'Safari/iOS', 'gb-lower', 'Asia/Tokyo')`);
  assert.equal((await one(`select ip_country from private.account_devices where device_hash = '${hash('b')}'`)).ip_country, null, 'malformed country dropped');

  // Features: paid top-ups only (not processing, not usage), session start, activity before it.
  const features = (await one(`select public.purchase_risk_features('${USER}', '${WS}', '${SESSION}', '${hash('b')}') as f`)).f;
  assert.equal(features.paid_count, 3);
  assert.equal(features.paid_max_cents, 2000);
  assert.equal(features.paid_median_cents, 1000);
  assert.equal(features.paid_at.length, 3);
  assert.equal(features.recent_24h_count, 1);
  assert.equal(features.recent_24h_cents, 500);
  assert.equal(features.has_totp, false, 'unverified factor does not count');
  assert.equal(features.display_time_zone, 'Europe/London');
  assert.ok(features.session_created_at, 'session found');
  // The refresh 2 minutes ago is inside this session; the login 40 days ago and usage 45 days ago are before it.
  const lastActivityAge = Date.now() - new Date(features.last_activity_before_session).getTime();
  assert.ok(lastActivityAge > 39 * 86400000 && lastActivityAge < 41 * 86400000, `last activity ~40 days ago, got ${lastActivityAge}`);
  assert.equal(features.devices.length, 2);
  assert.deepEqual(features.devices.map((d) => d.current).sort(), [false, true]);
  // A long session: its own refreshes count as use once over a day old, so a daily user who signed
  // in months ago isn't dormant.
  await db.exec(`
    insert into auth.sessions (id, user_id, created_at) values ('${LONG_SESSION}', '${USER}', now() - interval '100 days');
    insert into auth.audit_log_entries (payload, created_at) values (json_build_object('actor_id', '${USER}', 'action', 'token_refreshed'), now() - interval '2 days');
  `);
  const long = (await one(`select public.purchase_risk_features('${USER}', '${WS}', '${LONG_SESSION}', null) as f`)).f;
  const longAge = Date.now() - new Date(long.last_activity_before_session).getTime();
  assert.ok(longAge > 1.9 * 86400000 && longAge < 2.1 * 86400000, `long session: last activity ~2 days ago, got ${longAge}`);
  // In the 5-minute session, the refresh 2 days ago is before it and counts as usual.
  const shortAge = Date.now() - new Date((await one(`select public.purchase_risk_features('${USER}', '${WS}', '${SESSION}', null) as f`)).f.last_activity_before_session).getTime();
  assert.ok(shortAge < 2.1 * 86400000, 'activity before the session counts');

  // An authenticator confirms only once every one on the account is a day old.
  await db.exec(`insert into auth.mfa_factors (user_id, factor_type, status, created_at) values ('${USER}', 'totp', 'verified', now() - interval '30 days')`);
  const hasTotp = async () => (await one(`select public.purchase_risk_features('${USER}', '${WS}', '${SESSION}', null) as f`)).f.has_totp;
  assert.equal(await hasTotp(), true, 'month-old authenticator');
  await db.exec(`insert into auth.mfa_factors (user_id, factor_type, status, created_at) values ('${USER}', 'totp', 'verified', now() - interval '2 hours')`);
  assert.equal(await hasTotp(), false, 'one added in the last day: email codes until it is a day old');
  await db.exec(`delete from auth.mfa_factors where user_id = '${USER}' and status = 'verified'`);

  // A password reset counts once completed (a session signed in through the reset link), not when
  // a reset email or sign-in code is sent.
  assert.equal(features.recovery_completed_at, null, 'reset email alone does not count');
  await db.exec(`update auth.users set recovery_sent_at = now() where id = '${USER}'`);
  await db.exec(`insert into auth.mfa_amr_claims (session_id, authentication_method) values ('${SESSION_2}', 'otp')`);
  const recovery = async () => (await one(`select public.purchase_risk_features('${USER}', '${WS}', '${SESSION}', null) as f`)).f.recovery_completed_at;
  assert.equal(await recovery(), null, 'a sign-in code is not a reset');
  await db.exec(`insert into auth.mfa_amr_claims (session_id, authentication_method) values ('${SESSION_2}', 'recovery')`);
  assert.ok(await recovery(), 'completed reset');

  // Access added in the last hour: keys, management keys and members, this workspace only.
  const accessAdded = async () => (await one(`select public.purchase_risk_features('${USER}', '${WS}', '${SESSION}', null) as f`)).f.access_added_at;
  await db.exec(`insert into public.keys (workspace_id, created_at) values ('${WS}', now() - interval '2 hours'), (null, now())`);
  assert.equal(await accessAdded(), null, 'an older key, or another workspace\'s, does not count');
  await db.exec(`insert into public.workspace_members (workspace_id, user_id, joined_at) values ('${WS}', '${OTHER}', now() - interval '10 minutes')`);
  assert.ok(await accessAdded(), 'a member added 10 minutes ago');

  // Another session id that is not this user's is ignored.
  assert.equal((await one(`select public.purchase_risk_features('${OTHER}', '${WS}', '${SESSION}', null) as f`)).f.session_created_at, null);

  // Assessments let through count toward the day's purchases.
  const record = async (outcome, amount = 4000, band = 'allow') => (await one(
    `select public.purchase_risk_record('${USER}', '${WS}', '${SESSION}', 'saved_card', ${amount}, 10, '${band}', '[]', '{"ip_country":"GB"}', '${outcome}') as id`)).id;
  await record('allowed', 12000);
  await record('step_up_required', 90000, 'confirm');
  const f2 = (await one(`select public.purchase_risk_features('${USER}', '${WS}', '${SESSION}', null) as f`)).f;
  assert.equal(f2.recent_24h_count, 1);
  assert.equal(f2.recent_24h_cents, 12000, 'only let-through attempts count, and the larger total wins');

  // Confirming a retried purchase: right person, session, workspace and amount only.
  const pending = await record('step_up_required', 50000, 'confirm_fresh');
  const confirm = async (args) => (await one(`select public.purchase_risk_confirm(${args}) as r`)).r;
  assert.equal(await confirm(`'${pending}', '${OTHER}', '${SESSION}', '${WS}', 50000, 'email'`), null, 'other person');
  assert.equal(await confirm(`'${pending}', '${USER}', '${SESSION_2}', '${WS}', 50000, 'email'`), null, 'other session');
  assert.equal(await confirm(`'${pending}', '${USER}', '${SESSION}', '${WS}', 50001, 'email'`), null, 'other amount');
  assert.equal((await confirm(`'${pending}', '${USER}', '${SESSION}', '${WS}', 50000, null`)).outcome, 'step_up_required', 'read only');
  const confirmed = await confirm(`'${pending}', '${USER}', '${SESSION}', '${WS}', 50000, 'totp'`);
  assert.equal(confirmed.outcome, 'verified');
  assert.equal(confirmed.band, 'confirm_fresh');
  assert.equal((await one(`select verified_method from private.purchase_risk_assessments where id = '${pending}'`)).verified_method, 'totp');
  assert.equal(await confirm(`'${pending}', '${USER}', '${SESSION}', '${WS}', 50000, 'totp'`), null, 'one confirmation pays for one purchase');
  await db.exec(`update private.purchase_risk_assessments set created_at = now() - interval '16 minutes' where id = '${pending}'`);
  assert.equal(await confirm(`'${pending}', '${USER}', '${SESSION}', '${WS}', 50000, null`), null, 'too old');

  // Email codes: one a minute per session, 5 an hour per person, 5 tries, single use, grant.
  const start = async (session, code = 'c', assessment = 'null') => (await one(
    `select public.step_up_email_start('${USER}', '${session}', 'purchase', ${assessment}, '${hash(code)}') as r`)).r;
  const verify = async (session, id, code) => (await one(
    `select public.step_up_email_verify('${USER}', '${session}', '${id}', '${hash(code)}') as r`)).r;
  const grant = async (session, assessment = 'null') => (await one(
    `select public.step_up_grant_active('${USER}', '${session}', 'purchase', ${assessment}) as r`)).r;

  const first = await start(SESSION);
  assert.equal(first.status, 'ok');
  assert.equal((await start(SESSION)).status, 'wait', 'second code within a minute');
  assert.equal(await verify(SESSION_2, first.challenge_id, 'c'), 'expired', 'code is tied to its session');
  assert.equal(await verify(SESSION, first.challenge_id, 'd'), 'wrong');
  assert.equal(await grant(SESSION), false);
  assert.equal(await verify(SESSION, first.challenge_id, 'c'), 'ok');
  assert.equal(await grant(SESSION), true, 'grant for the session');
  assert.equal(await grant(SESSION_2), false, 'not for another session');
  assert.equal(await verify(SESSION, first.challenge_id, 'c'), 'expired', 'single use');
  assert.equal(await grant(SESSION, `'${pending}'`), false, 'a general grant does not cover a specific purchase');

  // Five wrong tries lock the code, even the right one after.
  await db.exec(`update private.step_up_challenges set created_at = now() - interval '2 minutes'`);
  const second = await start(SESSION, 'e', `'${pending}'`);
  for (let i = 0; i < 4; i += 1) assert.equal(await verify(SESSION, second.challenge_id, 'f'), 'wrong');
  assert.equal(await verify(SESSION, second.challenge_id, 'f'), 'too_many', 'fifth wrong try');
  assert.equal(await verify(SESSION, second.challenge_id, 'e'), 'too_many', 'locked');

  // A new code replaces the old one; a purchase-specific grant covers that purchase.
  await db.exec(`update private.step_up_challenges set created_at = now() - interval '2 minutes'`);
  const third = await start(SESSION, '1', `'${pending}'`);
  const fourthAttempt = await one(`select consumed_at from private.step_up_challenges where id = '${second.challenge_id}'`);
  assert.ok(fourthAttempt.consumed_at, 'older code retired');
  assert.equal(await verify(SESSION, third.challenge_id, '1'), 'ok');
  assert.equal(await grant(SESSION, `'${pending}'`), true);

  // Expired codes and grants stop working.
  await db.exec(`update private.step_up_challenges set created_at = now() - interval '2 minutes'`);
  const fourth = await start(SESSION, '2');
  await db.exec(`update private.step_up_challenges set expires_at = now() - interval '1 second' where id = '${fourth.challenge_id}'`);
  assert.equal(await verify(SESSION, fourth.challenge_id, '2'), 'expired');
  await db.exec(`update private.step_up_grants set expires_at = now() - interval '1 second'`);
  assert.equal(await grant(SESSION), false, 'grant expired');

  // Hourly cap per person (5 codes, across sessions): four sent so far.
  await db.exec(`update private.step_up_challenges set created_at = now() - interval '2 minutes'`);
  assert.equal((await start(SESSION_2, '3')).status, 'ok', 'fifth code in an hour');
  assert.equal((await start(SESSION, '4')).status, 'rate_limited', 'sixth code in an hour');

  // Grants: only the service role runs these; every table has RLS on.
  const can = async (role, fn) => (await one(`select has_function_privilege($1, $2, 'EXECUTE') as ok`, [role, fn])).ok;
  const fns = [
    'public.account_device_seen(uuid, text, text, text, text)',
    'public.purchase_risk_features(uuid, uuid, uuid, text)',
    'public.purchase_risk_record(uuid, uuid, uuid, text, integer, integer, text, jsonb, jsonb, text)',
    'public.purchase_risk_confirm(uuid, uuid, uuid, uuid, integer, text)',
    'public.step_up_email_start(uuid, uuid, text, uuid, text)',
    'public.step_up_email_verify(uuid, uuid, uuid, text)',
    'public.step_up_grant_active(uuid, uuid, text, uuid)',
  ];
  for (const fn of fns) {
    for (const role of ['anon', 'authenticated']) assert.equal(await can(role, fn), false, `${role} cannot run ${fn}`);
    assert.equal(await can('service_role', fn), true, `service_role runs ${fn}`);
  }
  for (const table of ['purchase_risk_assessments', 'account_devices', 'step_up_challenges', 'step_up_grants']) {
    assert.equal((await one(`select relrowsecurity from pg_class where oid = 'private.${table}'::regclass`)).relrowsecurity, true, `${table} has RLS`);
  }

  console.log('purchase-step-up: ok');
} finally {
  await db.close();
}
