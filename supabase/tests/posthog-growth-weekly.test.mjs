import { createHash } from "node:crypto";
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
      amount_nanos bigint, event_time timestamptz, created_at timestamptz, ref_id text,
      before_balance_nanos bigint, after_balance_nanos bigint);
    create table wallets(workspace_id uuid, balance_nanos bigint, auto_top_up_in_flight_until timestamptz, updated_at timestamptz);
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
  const sql = name => readFile(new URL("../" + name, import.meta.url), "utf8");
  // CREATE OR REPLACE preserves the existing service-only grants.
  await db.exec(await sql("migrations/20261224154756_posthog_growth_weekly.sql"));
  const migration = await sql("migrations/20261226190000_stripe_test_reporting.sql");
  for (const fn of ["posthog_growth_weekly", "stripe_apply_payment_intent_credit"]) {
    const definition = await sql("schemas/public/functions/" + fn + ".sql");
    const body = definition.split("$function$")[1].trim();
    assert(migration.includes(body), fn + " body differs from the desired definition");
  }
  await db.exec(migration);
  await db.query("insert into wallets values ($1,0,null,null)", [customer]);
  const credit = "select * from stripe_apply_payment_intent_credit($1,$2,$3,25000000000,'2026-12-20')";
  for (const kind of ["sandbox_top_up", "sandbox_top_up", "top_up"]) {
    await db.query(credit, [customer, "pi_sandbox", kind]);
  }
  assert.deepEqual((await db.query("select is_test,kind from credit_ledger where ref_id='pi_sandbox'")).rows,
    [{ is_test: true, kind: "top_up" }]);
  assert.equal(Number((await db.query("select balance_nanos from wallets")).rows[0].balance_nanos), 25000000000);

  // Substitute fixture digests without storing any real Stripe identifiers.
  let repair = await sql("migrations/20261226190001_classify_verified_stripe_entries.sql");
  const hashes = repair.match(/[a-f0-9]{64}/g);
  assert.equal(new Set(hashes).size, 47);
  const hash = id => createHash("sha256").update(id).digest("hex");
  repair = repair.replace(hashes[0], hash("pi_old")).replace(hashes.at(-1), hash("pi_cancel"));
  await db.exec(`
    insert into credit_ledger(ref_type,ref_id,status,amount_nanos,before_balance_nanos,after_balance_nanos)
    values ('Stripe_Payment_Intent','pi_old','Paid',25,0,25),
           ('Stripe_Payment_Intent','pi_cancel','Processing',0,25,25),
           ('Stripe_Payment_Intent','pi_other','Processing',0,25,25);
  `);
  await db.exec(repair);
  await db.exec(repair);
  assert.deepEqual((await db.query("select status,is_test from credit_ledger where ref_id in ('pi_old','pi_cancel','pi_other') order by ref_id")).rows,
    [{ status: "Canceled", is_test: false }, { status: "Paid", is_test: true }, { status: "Processing", is_test: false }]);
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
  assert.equal(Number(previous.first_topups), 0);
  assert.equal(Number(previous.topups_usd), 0);
  assert.equal(previous.mrr_usd, null);
  assert.equal(Number(previous.first_requests), 0);
  assert.equal(Number(empty.active_workspaces), 0);
  assert.equal(Number(empty.topups_usd), 0);
} finally {
  await db.close();
}
