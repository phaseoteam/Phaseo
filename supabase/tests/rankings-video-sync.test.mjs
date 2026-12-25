import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
const { PGlite } = await import(process.env.PGLITE_MODULE ?? '@electric-sql/pglite');
const db = new PGlite();
await db.exec(`
  create role anon; create role authenticated; create role service_role;
  create table gateway_requests (id uuid, created_at timestamptz, workspace_id uuid, endpoint text, usage jsonb);
  create table v2_request_facts (request_event_id uuid primary key, gateway_request_id uuid, gateway_request_created_at timestamptz, workspace_id uuid, occurred_at timestamptz);
  create table v2_request_usage (request_event_id uuid, meter_key text, modality text, unit text, quantity numeric, source text, billable boolean, sequence integer,
    primary key(request_event_id,meter_key,sequence));
  create table v2_analytics_outbox (request_event_id uuid primary key, workspace_id uuid, occurred_at timestamptz, status text, attempt_count integer, available_at timestamptz, last_error text, updated_at timestamptz);
  insert into gateway_requests values (md5('request')::uuid, '2026-09-19T01:00:00Z', md5('workspace')::uuid, 'video.generation', '{"output_video_seconds":2.75}');
  insert into v2_request_facts select md5('fact')::uuid,id,created_at,workspace_id,created_at from gateway_requests;
  insert into v2_request_usage values (md5('fact')::uuid,'output_video_seconds','video','seconds',1,'gateway',true,30),
    (md5('fact')::uuid,'input_tokens','text','tokens',17,'gateway',true,1);
`);
await db.exec(await readFile(new URL('../migrations/20260919121000_restore_request_usage_rollup_sync.sql', import.meta.url), 'utf8'));
const sync = async (workspace = 'workspace') => (await db.query(`select upsert_gateway_request_into_workspace_usage_rollup(md5('request')::uuid,'2026-09-19T01:00:00Z',md5($1)::uuid) as synced`, [workspace])).rows[0].synced;
await db.exec('set role service_role');
assert.equal(await sync('another-workspace'), false);
assert.equal(await sync(), true);
assert.equal(await sync(), true);
await db.exec('reset role');
let rows = (await db.query("select quantity from v2_request_usage where meter_key = 'output_video_seconds'")).rows;
assert.equal(rows.length, 1);
assert.equal(Number(rows[0].quantity), 2.75);
assert.equal(Number((await db.query("select quantity from v2_request_usage where meter_key = 'input_tokens'")).rows[0].quantity), 17);
assert.equal((await db.query('select status from v2_analytics_outbox')).rows[0].status, 'pending');
await db.exec("update gateway_requests set usage = '{\"output_video_seconds\":6.5}'; update v2_analytics_outbox set status = 'complete'; set role service_role;");
assert.equal(await sync(), true);
await db.exec('reset role');
rows = (await db.query("select quantity from v2_request_usage where meter_key = 'output_video_seconds'")).rows;
assert.equal(Number(rows[0].quantity), 6.5);
assert.equal((await db.query('select status from v2_analytics_outbox')).rows[0].status, 'pending');
for (const role of ['anon','authenticated']) {
  assert.equal((await db.query(`select has_function_privilege('${role}','upsert_gateway_request_into_workspace_usage_rollup(uuid,timestamptz,uuid)','execute') as allowed`)).rows[0].allowed, false);
}
// Apply the current rollup replacement over the existing video sync contract.
await db.exec(`
  alter table gateway_requests add column cost_nanos bigint, add column pricing_lines jsonb;
  alter table v2_request_facts add column cost_nanos bigint default 0;
  alter table v2_request_usage add column sku_meter_id uuid;
  create table v2_pricing_sku_meters (sku_meter_id uuid, sku_id uuid, meter_key text);
  create table v2_request_pricing_lines (request_event_id uuid, sku_id uuid, sku_meter_id uuid,
    meter_key text, quantity numeric, unit text, unit_price_nanos numeric, charged_nanos bigint);
  insert into v2_pricing_sku_meters values (md5('meter')::uuid,md5('sku')::uuid,'image_to_3d');
`);
await db.exec(await readFile(new URL('../migrations/20261225172243_record_three_d_face_count.sql', import.meta.url), 'utf8'));
assert.equal(await sync(), true);
await db.exec(`
  insert into v2_request_pricing_lines (request_event_id,meter_key,charged_nanos)
    values (md5('fact')::uuid,'input_tokens',0);
  update gateway_requests set endpoint = '3d.generate', usage = '{"image_to_3d":1,"additional_views":2}',
    cost_nanos = 750000000, pricing_lines = jsonb_build_array(
      jsonb_build_object('dimension','image_to_3d','quantity',1,'unit_price_usd','0.5','line_nanos',500000000,'rule_id',md5('meter')::uuid),
      jsonb_build_object('dimension','additional_views','quantity',2,'unit_price_usd','0.125','line_nanos',250000000));
  update v2_analytics_outbox set status = 'done';
  set role service_role;
`);
assert.equal(await sync('another-workspace'), false);
assert.equal(await sync(), true);
assert.equal(await sync(), true);
await db.exec('reset role');
assert.equal(Number((await db.query('select cost_nanos from v2_request_facts')).rows[0].cost_nanos), 750000000);
assert.deepEqual((await db.query("select meter_key, quantity::int from v2_request_usage where modality = '3d' order by meter_key")).rows,
  [{meter_key:'additional_views', quantity:2}, {meter_key:'image_to_3d', quantity:1}]);
assert.equal(Number((await db.query("select quantity from v2_request_usage where meter_key = 'input_tokens'")).rows[0].quantity), 17);
assert.equal((await db.query("select * from v2_request_pricing_lines where meter_key = 'input_tokens'")).rows.length, 1);
assert.deepEqual((await db.query('select sum(charged_nanos)::int as cost, count(sku_id)::int as linked from v2_request_pricing_lines')).rows,
  [{cost:750000000, linked:1}]);
assert.equal((await db.query('select status from v2_analytics_outbox')).rows[0].status, 'pending');
await db.exec(`
  update gateway_requests set usage = '{"text_to_3d":1,"custom_face_count":1}', cost_nanos = 2100000000,
    pricing_lines = '[{"dimension":"text_to_3d","quantity":1,"unit_price_usd":1.4,"line_nanos":1400000000},
                      {"dimension":"custom_face_count","quantity":1,"unit_price_usd":0.7,"line_nanos":700000000}]';
`);
assert.equal(await sync(), true);
assert.equal(await sync(), true);
assert.deepEqual((await db.query("select meter_key from v2_request_usage where modality = '3d' order by meter_key")).rows,
  [{meter_key:'custom_face_count'}, {meter_key:'text_to_3d'}]);
assert.equal(Number((await db.query('select sum(charged_nanos) as total from v2_request_pricing_lines')).rows[0].total), 2100000000);
await db.close();
console.log('Video sync SQL: late duration, retry idempotency, preserved meters, outbox requeue, and workspace scope passed.');
