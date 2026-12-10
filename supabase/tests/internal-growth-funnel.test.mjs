// Internal Growth page: the weekly funnel and 30-day revenue, leaving out Phaseo's own workspaces.
// Run: node supabase/tests/internal-growth-funnel.test.mjs
// (set PGLITE_MODULE to a pglite dist/index.js file URL when it is not installed here).
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const { PGlite } = await import(process.env.PGLITE_MODULE ?? '@electric-sql/pglite');

const read = (path) => readFile(new URL(path, import.meta.url), 'utf8').then((text) => text.replace(/\r\n/g, '\n'));
const migration = await read('../migrations/20261210120000_internal_growth_funnel.sql');
const schema = (path) => read(`../schemas/${path}`).then((text) => text.trimEnd());

// The migration carries each declarative definition verbatim, and the manifest lists them.
const paths = ['private/tables/metrics_excluded_workspaces.sql', 'public/functions/internal_growth_funnel.sql'];
for (const path of paths) assert.ok(migration.includes(await schema(path)), `migration includes ${path}`);
const manifest = JSON.parse(await readFile(new URL('../schemas/.pgdelta-export.json', import.meta.url), 'utf8'));
for (const list of ['loadOrder', 'files']) for (const path of paths) assert.ok(manifest[list].includes(path), `manifest ${list} lists ${path}`);
assert.doesNotMatch(migration, /\b(DROP|TRUNCATE|DELETE FROM)\b/i);

const db = new PGlite();
const id = (n) => `00000000-0000-0000-0000-${String(n).padStart(12, '0')}`;
const ADMIN = id(1), ALICE = id(2), BOB = id(3), CAROL = id(4);
const W_ADMIN = id(11), W_ALICE = id(12), W_BOB = id(13), W_PARTNER = id(14), W_CAROL = id(15);

try {
  await db.exec(`
    create role anon; create role authenticated; create role service_role;
    create schema if not exists private; create schema auth;
    create type public.user_role as enum ('user', 'admin');
    create table auth.users (id uuid primary key, created_at timestamptz not null default now());
    create table public.users (user_id uuid primary key, role public.user_role not null default 'user');
    create table public.workspaces (id uuid primary key, owner_user_id uuid, created_at timestamptz not null default now());
    create table public.keys (id uuid primary key default gen_random_uuid(), workspace_id uuid, name text not null default 'key', key_kind text, created_at timestamptz not null default now());
    create table public.gateway_requests (id bigserial primary key, workspace_id uuid, success boolean, created_at timestamptz not null default now());
    create table public.credit_ledger (id uuid primary key default gen_random_uuid(), workspace_id uuid, event_time timestamptz, created_at timestamptz not null default now(),
      kind text, amount_nanos bigint, status text, ref_type text);
    create table public.workspace_enterprise_quotes (id uuid primary key, monthly_price_cents integer);
    create table public.workspace_addon_subscriptions (id uuid primary key default gen_random_uuid(), workspace_id uuid, quote_id uuid, status text,
      metadata jsonb not null default '{}', created_at timestamptz not null default now());
  `);
  await db.exec(migration);

  // "This week" is the current UTC week; d(n) is n days ago.
  const d = (days) => `now() - interval '${days} days'`;
  await db.exec(`
    insert into auth.users (id, created_at) values ('${ADMIN}', ${d(0)}), ('${ALICE}', ${d(0)}), ('${BOB}', ${d(0)}), ('${CAROL}', ${d(60)});
    insert into public.users (user_id, role) values ('${ADMIN}', 'admin'), ('${ALICE}', 'user'), ('${BOB}', 'user'), ('${CAROL}', 'user');
    insert into public.workspaces (id, owner_user_id, created_at) values
      ('${W_ADMIN}', '${ADMIN}', ${d(0)}), ('${W_ALICE}', '${ALICE}', ${d(0)}), ('${W_BOB}', '${BOB}', ${d(0)}),
      ('${W_PARTNER}', '${BOB}', ${d(0)}), ('${W_CAROL}', '${CAROL}', ${d(60)});
    insert into private.metrics_excluded_workspaces (workspace_id, reason) values ('${W_PARTNER}', 'partner test account');
    -- Keys: Alice's first standard key now (an older OAuth key does not count); admin and partner keys are left out.
    -- Bob only used Chat, which created its managed key: that is not an API key.
    insert into public.keys (workspace_id, name, key_kind, created_at) values
      ('${W_BOB}', '__chat_route_managed_key__', 'standard', ${d(0)}), ('${W_BOB}', '__slack_agent_managed_key__', 'standard', ${d(0)});
    insert into public.keys (workspace_id, key_kind, created_at) values
      ('${W_ALICE}', 'oauth_delegated', ${d(40)}), ('${W_ALICE}', 'standard', ${d(0)}), ('${W_ALICE}', 'standard', ${d(0)}),
      ('${W_ADMIN}', 'standard', ${d(0)}), ('${W_PARTNER}', 'standard', ${d(0)}), ('${W_CAROL}', 'standard', ${d(60)});
    -- Requests: Alice's first success is now; a failure does not count; Carol's first was long ago.
    insert into public.gateway_requests (workspace_id, success, created_at) values
      ('${W_ALICE}', true, ${d(0)}), ('${W_ALICE}', true, ${d(0)}), ('${W_BOB}', false, ${d(0)}),
      ('${W_ADMIN}', true, ${d(0)}), ('${W_CAROL}', true, ${d(60)}), ('${W_CAROL}', true, ${d(0)});
    -- Top-ups: Alice $10 now (her first); Carol $20 twenty days ago and $5 forty days ago (outside 30 days);
    -- promo credit, a failed payment, the admin's and the partner's top-ups are left out.
    insert into public.credit_ledger (workspace_id, event_time, kind, amount_nanos, status, ref_type) values
      ('${W_ALICE}', ${d(0)}, 'top_up', 10000000000, 'succeeded', 'Stripe_Payment_Intent'),
      ('${W_CAROL}', ${d(20)}, 'auto_top_up', 20000000000, 'paid', 'Stripe_Payment_Intent'),
      ('${W_CAROL}', ${d(40)}, 'top_up', 5000000000, 'paid', 'Stripe_Payment_Intent'),
      ('${W_BOB}', ${d(0)}, 'promo_code', 5000000000, 'succeeded', null),
      ('${W_BOB}', ${d(0)}, 'top_up', 7000000000, 'failed', 'Stripe_Payment_Intent'),
      ('${W_ADMIN}', ${d(0)}, 'top_up', 900000000000, 'succeeded', 'Stripe_Payment_Intent'),
      ('${W_PARTNER}', ${d(0)}, 'top_up', 50000000000, 'succeeded', 'Stripe_Payment_Intent');
    -- Subscriptions: Carol pays $29 a month; a demo subscription and the admin's are left out.
    insert into public.workspace_enterprise_quotes (id, monthly_price_cents) values ('${id(91)}', 2900), ('${id(92)}', 7900);
    insert into public.workspace_addon_subscriptions (workspace_id, quote_id, status, metadata, created_at) values
      ('${W_CAROL}', '${id(91)}', 'active', '{}', ${d(30)}),
      ('${W_BOB}', '${id(92)}', 'active', '{"demo": true}', ${d(0)}),
      ('${W_ADMIN}', '${id(92)}', 'active', '{}', ${d(0)}),
      ('${W_ALICE}', '${id(92)}', 'canceled', '{}', ${d(0)});
  `);

  const rows = (await db.query('select * from public.internal_growth_funnel(3)')).rows;
  assert.equal(rows.length, 3, 'one row per requested week');
  assert.ok(rows[0].week_start > rows[1].week_start, 'newest week first');
  const now = rows[0];
  assert.equal(now.signups, 2, 'Alice and Bob; the admin account is left out');
  assert.equal(now.new_workspaces, 2, 'Alice and Bob; admin-owned and excluded workspaces are left out');
  assert.equal(now.first_keys, 1, "Alice's first standard key");
  assert.equal(now.first_requests, 1, "Alice's first successful request; Carol's first was earlier");
  assert.equal(now.first_top_ups, 1, 'Alice');
  assert.equal(Number(now.top_up_nanos), 10_000_000_000, 'only real paid top-ups this week');
  assert.equal(now.paying_workspaces_30d, 2, 'Alice and Carol paid in the last 30 days');
  assert.equal(Number(now.top_up_nanos_30d), 30_000_000_000, '$10 + $20; the $5 forty days ago is outside the window');
  assert.equal(now.subscriptions_active, 1, "Carol's subscription; demo, admin and cancelled ones are left out");
  assert.equal(Number(now.subscription_monthly_cents), 2900);
  assert.ok(new Date(now.week_end) <= new Date(), 'the current week ends now');

  // Requested weeks are clamped to 1..104.
  assert.equal((await db.query('select count(*)::int as n from public.internal_growth_funnel(0)')).rows[0].n, 1);
  assert.equal((await db.query('select count(*)::int as n from public.internal_growth_funnel(500)')).rows[0].n, 104);

  // Service role only.
  const grants = (await db.query(`select grantee from information_schema.routine_privileges
    where routine_schema = 'public' and routine_name = 'internal_growth_funnel' and privilege_type = 'EXECUTE'`)).rows.map((row) => row.grantee);
  assert.ok(grants.includes('service_role'));
  for (const role of ['anon', 'authenticated', 'PUBLIC']) assert.ok(!grants.includes(role), `${role} cannot execute`);

  console.log('internal-growth-funnel: ok');
} finally {
  await db.close();
}
