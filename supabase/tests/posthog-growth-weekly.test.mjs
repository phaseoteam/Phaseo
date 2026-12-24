import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const { PGlite } = await import(process.env.PGLITE_MODULE);
const db = new PGlite();
const customer = "00000000-0000-4000-8000-000000000001";
const excluded = "00000000-0000-4000-8000-000000000002";
const admin = "00000000-0000-4000-8000-000000000003";

try {
  await db.exec(`
    create role anon;
    create role authenticated;
    create role service_role;
    create table users(user_id int, role text, created_at timestamptz);
    create table workspaces(id uuid, owner_user_id int, created_at timestamptz);
    create table keys(workspace_id uuid, key_kind text, name text, created_at timestamptz);
    create table gateway_requests(workspace_id uuid, success boolean, provider text, created_at timestamptz);
    create table credit_ledger(workspace_id uuid, ref_type text, kind text, status text,
      amount_nanos bigint, event_time timestamptz, created_at timestamptz);
    create table v2_private_usage_daily(workspace_id uuid, usage_date date, successful_requests int, provider_model_id text);
    create table workspace_addon_subscriptions(workspace_id uuid, quote_id int, status text, provider_subscription_id text, metadata jsonb);
    create table workspace_enterprise_quotes(workspace_id uuid, id int, monthly_price_cents int);

    insert into users values (1,'editor','2026-12-21'),(2,'user','2026-12-21'),(3,'admin','2026-12-21');
    insert into workspaces values ('${customer}',1,'2026-12-21'),('${excluded}',2,'2026-12-21'),('${admin}',3,'2026-12-21');
    insert into keys values ('${customer}','standard','__chat_route_managed_key__','2026-12-20'),
      ('${customer}','standard','real','2026-12-21');
    insert into gateway_requests values ('${customer}',true,'fake-provider','2026-12-20'),
      ('${customer}',false,'real','2026-12-20'),('${customer}',true,'real','2026-12-21');
    insert into credit_ledger values
      ('${customer}','Stripe_Payment_Intent','top_up','Paid',1250000000,null,'2026-12-21'),
      ('${customer}','Stripe_Payment_Intent','auto_top_up','succeeded',1000000000,'2026-12-22',null),
      ('${customer}','Stripe_Payment_Intent','promo','paid',1000000000,null,'2026-12-20');
    insert into v2_private_usage_daily values ('${customer}','2026-12-20',1,null),
      ('${customer}','2026-12-21',1,null),('${customer}','2026-12-22',2,null);
    insert into workspace_enterprise_quotes values ('${customer}',1,1750);
    insert into workspace_addon_subscriptions values ('${customer}',1,'active','sub','{}'),
      ('${customer}',null,'active','other','{}'),('${customer}',1,'active','demo','{"demo":true}');
    set timezone to 'America/Los_Angeles';
  `);
  await db.exec(await readFile(new URL("../schemas/public/functions/posthog_growth_weekly.sql", import.meta.url), "utf8"));
  const query = `select week_start::text as monday, * from posthog_growth_weekly('2026-12-24T03:37Z',array['${excluded}']::uuid[])`;
  for (const role of ["anon", "authenticated"]) {
    await db.exec("set role " + role);
    await assert.rejects(db.query(query), /permission denied/);
    await db.exec("reset role");
  }
  await db.exec("set role service_role");
  const { rows } = await db.query(query);
  assert.equal(rows.length, 12);
  const [current, previous, empty] = rows;
  assert.equal(current.monday, "2026-12-21");
  assert.equal(Number(current.signups), 2);
  for (const key of ["new_workspaces", "first_keys", "first_requests", "first_topups",
    "activated_same_week", "paid_same_week", "payers_30d", "active_workspaces",
    "previous_active", "returning_workspaces", "unpriced_subscriptions"]) {
    assert.equal(Number(current[key]), 1, key);
  }
  assert.equal(Number(current.mrr_usd), 17.5);
  assert.equal(Number(current.topups_usd), 2.25);
  assert.equal(Number(current.topups_30d_usd), 2.25);
  assert.equal(previous.mrr_usd, null);
  assert.equal(Number(previous.first_requests), 0);
  assert.equal(Number(empty.active_workspaces), 0);
  assert.equal(Number(empty.topups_usd), 0);
} finally {
  await db.close();
}
