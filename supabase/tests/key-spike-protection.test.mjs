// Spike protection for API keys: alerts and pauses from public.sweep_key_spikes, the workspace
// setting, cooldowns, and which keys are left alone.
// Run: node supabase/tests/key-spike-protection.test.mjs
// (set PGLITE_MODULE to a pglite dist/index.js file URL when it is not installed here).
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const { PGlite } = await import(process.env.PGLITE_MODULE ?? '@electric-sql/pglite');

const read = (path) => readFile(new URL(path, import.meta.url), 'utf8').then((text) => text.replace(/\r\n/g, '\n'));
const migration = await read('../migrations/20261209182854_key_spike_protection.sql');
const schema = (path) => read(`../schemas/${path}`).then((text) => text.trimEnd());

const paths = [
  'private/tables/key_spike_settings.sql',
  'private/tables/key_spike_events.sql',
  'private/tables/key_resumes.sql',
  'private/functions/record_key_resumed.sql',
  'public/functions/sweep_key_spikes.sql',
  'public/functions/key_spike_protection_get.sql',
  'public/functions/key_spike_protection_set.sql',
];
for (const path of paths) assert.ok(migration.includes(await schema(path)), `migration includes ${path}`);
const manifest = JSON.parse(await readFile(new URL('../schemas/.pgdelta-export.json', import.meta.url), 'utf8'));
for (const list of ['loadOrder', 'files']) for (const path of paths) assert.ok(manifest[list].includes(path), `manifest ${list} lists ${path}`);
assert.doesNotMatch(migration.replace(/\$function\$[\s\S]*?\$function\$/g, ''), /\b(DROP|TRUNCATE|DELETE FROM)\b/i);

const db = new PGlite();
const one = async (sql, params = []) => (await db.query(sql, params)).rows[0];
const WS = '11111111-1111-1111-1111-111111111111';
const WS_ALERT = '22222222-2222-2222-2222-222222222222';
const OWNER = '33333333-3333-3333-3333-333333333333';
const ADMIN = '44444444-4444-4444-4444-444444444444';
const MEMBER = '55555555-5555-5555-5555-555555555555';
const K_OLD = 'a0000000-0000-0000-0000-000000000001';
const K_NEW = 'a0000000-0000-0000-0000-000000000002';
const K_STEADY = 'a0000000-0000-0000-0000-000000000003';
const K_CHAT = 'a0000000-0000-0000-0000-000000000004';
const K_ALERTWS = 'a0000000-0000-0000-0000-000000000005';
const K_EDGE = 'a0000000-0000-0000-0000-000000000006';
const K_VIDEO = 'a0000000-0000-0000-0000-000000000007';
const K_RESUMED = 'a0000000-0000-0000-0000-000000000008';
const K_LATE = 'a0000000-0000-0000-0000-000000000009';
const NOW = '2026-12-09 18:00:00+00';
const usd = (n) => BigInt(Math.round(n * 1e9)).toString();

try {
  await db.exec(`
    create role anon; create role authenticated; create role service_role;
    create schema if not exists private; create schema auth;
    create table auth.users (id uuid primary key, email text);
    create type public.workspace_role as enum ('owner', 'admin', 'member');
    create table public.workspaces (id uuid primary key, name text not null);
    create table public.workspace_members (workspace_id uuid, user_id uuid, role public.workspace_role not null);
    create table public.keys (id uuid primary key, workspace_id uuid not null, name text, prefix text, status text not null default 'active', key_kind text not null default 'standard', created_at timestamptz not null default now());
    create table public.v2_private_usage_15m (workspace_id uuid, bucket_start timestamptz, key_id uuid, cost_nanos bigint);
    create table public.gateway_requests (workspace_id uuid, key_id uuid, created_at timestamptz, success boolean, endpoint text, cost_nanos bigint);
    create table public.email_outbox (id uuid primary key default gen_random_uuid(), kind text not null, template text not null default 'generic', to_email text not null, workspace_id uuid, user_id uuid, payload jsonb not null default '{}', dedupe_key text, sent_at timestamptz);
    create unique index email_outbox_dedupe_key_unique on public.email_outbox (dedupe_key);
    create table public.workspace_audit_events (id uuid primary key default gen_random_uuid(), workspace_id uuid not null, actor_user_id uuid, action text not null, target_type text not null, target_id text not null, target_name text, metadata jsonb not null default '{}', request_id text, created_at timestamptz not null default now());
  `);
  // A key turned back on an hour before this shipped: the migration seeds its resume from the audit log.
  await db.exec(`
    insert into public.keys (id, workspace_id, name, prefix) values ('b0000000-0000-0000-0000-000000000001', '${WS}', 'Seeded', 'aistats_v1_sk_sed');
    insert into public.workspace_audit_events (workspace_id, action, target_type, target_id, created_at)
      values ('${WS}', 'api_key.resumed', 'api_key', 'b0000000-0000-0000-0000-000000000001', now() - interval '1 hour'),
             ('${WS}', 'api_key.resumed', 'api_key', 'not-a-key', now() - interval '1 hour');
  `);
  await db.exec(migration);
  assert.equal((await one(`select count(*)::int as n from private.key_resumes where key_id = 'b0000000-0000-0000-0000-000000000001'`)).n, 1, 'recent resumes seeded at rollout');
  assert.equal((await one(`select count(*)::int as n from private.key_resumes`)).n, 1, 'only real keys');

  await db.exec(`
    insert into auth.users values ('${OWNER}', 'owner@example.com'), ('${ADMIN}', 'admin@example.com'), ('${MEMBER}', 'member@example.com');
    insert into public.workspaces values ('${WS}', 'Acme'), ('${WS_ALERT}', 'Alert Only');
    insert into public.workspace_members values ('${WS}', '${OWNER}', 'owner'), ('${WS}', '${ADMIN}', 'admin'), ('${WS}', '${MEMBER}', 'member'), ('${WS_ALERT}', '${OWNER}', 'owner');
    insert into public.keys (id, workspace_id, name, prefix, created_at) values
      ('${K_OLD}', '${WS}', 'Production', 'aistats_v1_sk_old', timestamptz '${NOW}' - interval '90 days'),
      ('${K_NEW}', '${WS}', 'Launch', 'aistats_v1_sk_new', timestamptz '${NOW}' - interval '2 hours'),
      ('${K_STEADY}', '${WS}', 'Batch', 'aistats_v1_sk_bat', timestamptz '${NOW}' - interval '90 days'),
      ('${K_CHAT}', '${WS}', '__chat_route_managed_key__', 'aistats_v1_sk_cht', timestamptz '${NOW}' - interval '90 days'),
      ('${K_ALERTWS}', '${WS_ALERT}', 'Other', 'aistats_v1_sk_oth', timestamptz '${NOW}' - interval '90 days');
  `);
  // Usual spend: K_OLD $1/hour over the week; K_STEADY $50/hour.
  await db.exec(`
    insert into public.v2_private_usage_15m (workspace_id, bucket_start, key_id, cost_nanos)
    select '${WS}', timestamptz '${NOW}' - interval '2 hours' - make_interval(hours => h), '${K_OLD}', ${usd(1)} from generate_series(0, 160) h;
    insert into public.v2_private_usage_15m (workspace_id, bucket_start, key_id, cost_nanos)
    select '${WS}', timestamptz '${NOW}' - interval '2 hours' - make_interval(hours => h), '${K_STEADY}', ${usd(50)} from generate_series(0, 160) h;
  `);
  const spend = (key, ws, amount, minutesAgo = 20) => db.exec(
    `insert into public.v2_private_usage_15m (workspace_id, bucket_start, key_id, cost_nanos) values ('${ws}', timestamptz '${NOW}' - make_interval(mins => ${minutesAgo}), '${key}', ${usd(amount)})`);
  const sweep = async (at = NOW) => (await one(`select public.sweep_key_spikes($1::timestamptz) as r`, [at])).r;
  const status = async (key) => (await one(`select status from public.keys where id = '${key}'`)).status;
  const emails = async (key) => (await db.query(`select to_email, payload->>'action' as action from public.email_outbox where payload->>'key_id' = '${key}' order by to_email`)).rows;

  // Nothing unusual: nothing happens.
  await spend(K_OLD, WS, 2);
  assert.deepEqual(await sweep(), { alerts: 0, paused: [] });

  // $30 in the hour against ~$1 usual: an alert to the owner and admin, not the member. The key keeps working.
  await spend(K_OLD, WS, 28, 10);
  assert.deepEqual(await sweep(), { alerts: 1, paused: [] });
  assert.equal(await status(K_OLD), 'active');
  assert.deepEqual(await emails(K_OLD), [{ to_email: 'admin@example.com', action: 'alert' }, { to_email: 'owner@example.com', action: 'alert' }]);
  // Within 6 hours: no second alert.
  assert.deepEqual(await sweep(), { alerts: 0, paused: [] });

  // $150 in the hour, 10x+ usual and over $100: paused, audited, emailed, reported for the gateway.
  await spend(K_OLD, WS, 120, 5);
  assert.deepEqual(await sweep(), { alerts: 0, paused: [K_OLD] });
  assert.equal(await status(K_OLD), 'paused');
  const audit = await one(`select action, actor_user_id, metadata->>'source' as source from public.workspace_audit_events where target_id = '${K_OLD}'`);
  assert.deepEqual(audit, { action: 'api_key.paused', actor_user_id: null, source: 'spike_protection' });
  assert.equal((await emails(K_OLD)).filter((e) => e.action === 'paused').length, 2);

  // Someone turns it back on: for 24 hours it is only alerted about (and not within 6 hours of the pause).
  await db.exec(`update public.keys set status = 'active' where id = '${K_OLD}'`);
  assert.deepEqual(await sweep(), { alerts: 0, paused: [] });
  assert.equal(await status(K_OLD), 'active');
  const later = "2026-12-10 01:00:00+00"; // 7 hours after the pause: past the 6-hour alert cooldown
  await spend(K_OLD, WS, 200, -400); // in the hour before `later`
  assert.deepEqual(await sweep(later), { alerts: 1, paused: [] }, 'alert only within 24h of a pause');

  // A new key (under a day old) is never paused, only alerted about.
  await spend(K_NEW, WS, 500);
  assert.deepEqual(await sweep(), { alerts: 1, paused: [] });
  assert.equal(await status(K_NEW), 'active');

  // A busy key spending its usual amount is left alone; so are Phaseo's own chat keys.
  await spend(K_STEADY, WS, 60);
  await spend(K_CHAT, WS, 900);
  assert.deepEqual(await sweep(), { alerts: 0, paused: [] });

  // A workspace set to alert only never pauses; one set to off hears nothing.
  assert.equal((await one(`select public.key_spike_protection_set('${WS_ALERT}', 'alert', '${OWNER}') as m`)).m, 'alert');
  await spend(K_ALERTWS, WS_ALERT, 900);
  assert.deepEqual(await sweep(), { alerts: 1, paused: [] });
  assert.equal(await status(K_ALERTWS), 'active');
  await db.exec(`delete from private.key_spike_events where key_id = '${K_ALERTWS}'`);
  await one(`select public.key_spike_protection_set('${WS_ALERT}', 'off', '${OWNER}') as m`);
  assert.deepEqual(await sweep(), { alerts: 0, paused: [] });
  await assert.rejects(db.query(`select public.key_spike_protection_set('${WS_ALERT}', 'loud', '${OWNER}')`), /invalid_mode/);
  assert.equal((await one(`select count(*)::int as n from public.workspace_audit_events where action = 'key_spike_protection.updated'`)).n, 2);

  // The page's view: the setting (pause with no row) and recent events, newest first.
  const view = (await one(`select public.key_spike_protection_get('${WS}', '2026-12-10 02:00:00+00') as v`)).v;
  assert.equal(view.mode, 'pause');
  assert.deepEqual(view.events[0] && [view.events[0].key_name, view.events[0].action], ['Production', 'alert'], 'newest first');
  const seen = view.events.map((e) => `${e.key_name}:${e.action}`);
  for (const expected of ['Launch:alert', 'Production:paused']) assert.ok(seen.includes(expected), expected);
  assert.ok(view.events.every((e) => e.key_name !== 'Other'), 'only this workspace');
  assert.equal((await one(`select public.key_spike_protection_get('${WS_ALERT}', '2026-12-10 02:00:00+00') as v`)).v.mode, 'off');

  // Review round 1 cases, at later times so they don't touch the events above.
  await db.exec(`insert into public.keys (id, workspace_id, name, prefix, created_at) values
    ('${K_EDGE}', '${WS}', 'Edge', 'aistats_v1_sk_edg', timestamptz '${NOW}' - interval '90 days'),
    ('${K_VIDEO}', '${WS}', 'Video', 'aistats_v1_sk_vid', timestamptz '${NOW}' - interval '90 days'),
    ('${K_RESUMED}', '${WS}', 'Resumed', 'aistats_v1_sk_res', timestamptz '${NOW}' - interval '90 days'),
    ('${K_LATE}', '${WS}', 'Late', 'aistats_v1_sk_lat', timestamptz '${NOW}' - interval '90 days')`);
  // Only whole buckets inside the hour count. Swept at 18:05: the 17:00 bucket straddles the edge and
  // counts towards the usual spend ($9 / 168 an hour); $120 in the 17:15 bucket pauses.
  const edgeAt = '2026-12-12 18:05:00+00';
  await db.exec(`insert into public.v2_private_usage_15m values
    ('${WS}', '2026-12-12 17:00:00+00', '${K_EDGE}', ${usd(9)}),
    ('${WS}', '2026-12-12 17:15:00+00', '${K_EDGE}', ${usd(120)})`);
  assert.deepEqual(await sweep(edgeAt), { alerts: 0, paused: [K_EDGE] }, 'whole buckets inside the hour count');
  // A $330 charge at 19:01 (bucket 19:00), swept at 20:10: nothing in the last hour, nothing happens.
  const lateAt = '2026-12-12 20:10:00+00';
  await db.exec(`insert into public.v2_private_usage_15m values ('${WS}', '2026-12-12 19:00:00+00', '${K_LATE}', ${usd(330)})`);
  assert.deepEqual(await sweep(lateAt), { alerts: 0, paused: [] }, 'spend before the hour never counts');
  // The usual spend ignores the bucket just before its week: $4,000 there doesn't hide $110 in the
  // last hour.
  const weekAt = '2026-12-12 23:00:00+00';
  await db.exec(`insert into public.v2_private_usage_15m values
    ('${WS}', timestamptz '${weekAt}' - interval '1 hour' - interval '168 hours' - interval '15 minutes', '${K_LATE}', ${usd(4000)}),
    ('${WS}', timestamptz '${weekAt}' - interval '30 minutes', '${K_LATE}', ${usd(110)})`);
  assert.deepEqual(await sweep(weekAt), { alerts: 0, paused: [K_LATE] }, 'spend outside the week is not usual spend');
  // The bucket straddling the start of the week counts towards the usual spend: $2,000 there
  // ($11.90 an hour) keeps $110 in the last hour (9.2x) at an alert, not a pause.
  const weekStartAt = '2026-12-13 05:05:00+00';
  await db.exec(`insert into public.keys (id, workspace_id, name, prefix, created_at) values
    ('c0000000-0000-0000-0000-000000000001', '${WS}', 'Week start', 'aistats_v1_sk_wks', timestamptz '${NOW}' - interval '90 days')`);
  await db.exec(`insert into public.v2_private_usage_15m values
    ('${WS}', timestamptz '${weekStartAt}' - interval '1 hour' - interval '168 hours' - interval '5 minutes', 'c0000000-0000-0000-0000-000000000001', ${usd(2000)}),
    ('${WS}', timestamptz '${weekStartAt}' - interval '35 minutes', 'c0000000-0000-0000-0000-000000000001', ${usd(110)})`);
  assert.deepEqual(await sweep(weekStartAt), { alerts: 1, paused: [] }, 'the bucket at the start of the week counts as usual spend');

  // Video, batch, music and realtime jobs count too (they aren't in the usage rollup).
  const videoAt = '2026-12-13 12:00:00+00';
  await db.exec(`insert into public.gateway_requests values
    ('${WS}', '${K_VIDEO}', timestamptz '${videoAt}' - interval '20 minutes', true, 'video.generation', ${usd(150)}),
    ('${WS}', '${K_VIDEO}', timestamptz '${videoAt}' - interval '15 minutes', false, 'video.generation', ${usd(500)})`);
  assert.deepEqual(await sweep(videoAt), { alerts: 0, paused: [K_VIDEO] }, 'successful video spend pauses');
  // Turned back on in the last 24 hours (private.key_resumes): only alerted about, even when the
  // pause itself is older than a day.
  const resumedAt = '2026-12-14 12:00:00+00';
  await db.exec(`insert into private.key_spike_events (workspace_id, key_id, action, recent_nanos, baseline_nanos, fired_at)
    values ('${WS}', '${K_RESUMED}', 'paused', ${usd(200)}, 0, timestamptz '${resumedAt}' - interval '25 hours')`);
  await db.exec(`insert into private.key_resumes (key_id, resumed_at) values ('${K_RESUMED}', timestamptz '${resumedAt}' - interval '10 minutes')`);
  await db.exec(`insert into public.v2_private_usage_15m values ('${WS}', timestamptz '${resumedAt}' - interval '30 minutes', '${K_RESUMED}', ${usd(300)})`);
  assert.deepEqual(await sweep(resumedAt), { alerts: 1, paused: [] }, 'grace after someone turns it back on');

  // The trigger records a paused key turned back on, in the same statement; other changes don't.
  await db.exec(`delete from private.key_resumes where key_id = '${K_EDGE}'`);
  await db.exec(`update public.keys set name = 'Edge 2' where id = '${K_EDGE}'`);
  assert.equal((await one(`select count(*)::int as n from private.key_resumes where key_id = '${K_EDGE}'`)).n, 0, 'a rename is not a resume');
  await db.exec(`update public.keys set status = 'active' where id = '${K_EDGE}'`);
  assert.equal((await one(`select count(*)::int as n from private.key_resumes where key_id = '${K_EDGE}'`)).n, 1, 'paused to active is recorded');

  // Service role only.
  for (const fn of ['sweep_key_spikes(timestamp with time zone)', 'key_spike_protection_get(uuid, timestamp with time zone)', 'key_spike_protection_set(uuid, text, uuid)']) {
    for (const role of ['anon', 'authenticated']) {
      assert.equal((await one(`select has_function_privilege('${role}', 'public.${fn}', 'execute') as p`)).p, false, `${role} cannot run ${fn}`);
    }
    assert.equal((await one(`select has_function_privilege('service_role', 'public.${fn}', 'execute') as p`)).p, true);
  }
  for (const table of ['key_spike_settings', 'key_spike_events']) {
    assert.equal((await one(`select relrowsecurity as r from pg_class where oid = 'private.${table}'::regclass`)).r, true);
  }
  console.log('key-spike-protection: ok');
} finally {
  await db.close();
}
