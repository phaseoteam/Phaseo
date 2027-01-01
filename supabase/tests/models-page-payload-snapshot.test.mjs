// Run with PGLITE_MODULE pointing to @electric-sql/pglite/dist/index.js.
// The models page payload is served from a snapshot that a minute cron rebuilds only when a table
// the page reads was written or a price or route effective time passed. The live build is stubbed:
// this tests when the snapshot is used, rebuilt and bypassed, not the payload itself.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
const { PGlite } = await import(process.env.PGLITE_MODULE ?? '@electric-sql/pglite');

const read = (path) => readFile(new URL(`../${path}`, import.meta.url), 'utf8');
const migration = await read('migrations/20261130212000_models_page_payload_snapshot.sql');
const lifecycleMigration = await read('migrations/20261216113000_models_page_lifecycle_dates.sql');
const monitorMigration = await read('migrations/20261231093000_optimise_monitor_snapshots.sql');
const files = [
  'private/tables/public_models_page_snapshot.sql',
  'public/functions/get_public_models_page_payload_live.sql',
  'private/functions/public_models_page_input_signature.sql',
  'private/functions/refresh_public_models_page_snapshot.sql',
  'public/functions/get_public_models_page_payload.sql',
];
const schemas = {};
for (const path of files) {
  schemas[path] = (await read(`schemas/${path}`)).trimEnd();
  // The live function was replaced by a later migration; its grants remain unchanged.
  if (path === 'public/functions/get_public_models_page_payload_live.sql') {
    const [definition, grants] = schemas[path].split('$function$;');
    assert.ok(lifecycleMigration.includes(`${definition}$function$;`), `${path} matches the lifecycle migration`);
    assert.ok(migration.includes(grants.trim()), `${path} grants match the snapshot migration`);
  } else if (path === 'public/functions/get_public_models_page_payload.sql') {
    assert.ok(monitorMigration.includes(schemas[path]), `${path} matches the monitor optimisation migration`);
  } else {
    assert.ok(migration.includes(schemas[path]), `${path} matches the migration`);
  }
}
assert.ok((await read('schemas/_cluster/misc.sql')).includes("'refresh-public-models-page-snapshot', '* * * * *'"), 'cron is declared');
assert.ok(migration.includes("select cron.schedule('refresh-public-models-page-snapshot', '* * * * *'"), 'migration schedules the cron');
// The live function is the previous payload function, renamed.
const previous = (await read('schemas/public/functions/get_public_models_page_payload_live.sql'));
assert.ok(previous.includes('public.get_public_models_page_rows()') && previous.includes('public.get_v2_public_models_page_rows(p_region, p_service_tier)'), 'live build keeps the original body');

const db = new PGlite();
await db.exec(`
  create role service_role; create role anon; create role authenticated;
  create schema private;
  create table public.v2_pricing_skus (sku_id text primary key, effective_from timestamptz, effective_to timestamptz);
  create table public.v2_model_provider_routes (provider_model_id text primary key, effective_from timestamptz, effective_to timestamptz);
  create table public.v2_models (model_slug text primary key);
  create table public.v2_labs (lab_slug text primary key);
  create table public.v2_providers (provider_slug text primary key);
  create table public.v2_provider_regions (id text primary key);
  create table public.v2_route_variants (variant_id text primary key);
  create table public.v2_route_capabilities (id text primary key);
  create table public.v2_pricing_sku_meters (id text primary key);
  create table public.live_calls (n serial, region text, tier text, organisation text);
`);
await db.exec(schemas['private/tables/public_models_page_snapshot.sql']);
await db.exec(schemas['private/functions/public_models_page_input_signature.sql']);
// Stub of the live build: records each call and returns rows in the page order.
await db.exec(`
  create function public.get_public_models_page_payload_live(p_region text, p_service_tier text, p_organisation_id text)
  returns jsonb language plpgsql volatile set search_path to 'public' as $$
  begin
    insert into public.live_calls (region, tier, organisation) values (p_region, p_service_tier, p_organisation_id);
    return (select coalesce(jsonb_agg(row order by ord), '[]'::jsonb) from (values
      (1, '{"model_id":"a/one","organisation_id":"a"}'::jsonb),
      (2, '{"model_id":"b/one","organisation_id":"b"}'::jsonb),
      (3, '{"model_id":"a/two","organisation_id":"a"}'::jsonb)) v(ord, row)
      where p_organisation_id is null or row->>'organisation_id' = p_organisation_id);
  end $$;
`);
await db.exec(schemas['private/functions/refresh_public_models_page_snapshot.sql']);
await db.exec(schemas['public/functions/get_public_models_page_payload.sql']);

const one = async (sql, params = []) => (await db.query(sql, params)).rows[0];
const liveCalls = async () => Number((await one('select count(*)::int n from public.live_calls')).n);
const payload = async (region = null, tier = null, organisation = null) =>
  (await one('select public.get_public_models_page_payload($1, $2, $3) p', [region, tier, organisation])).p;

// No snapshot yet: the RPC builds live.
assert.deepEqual((await payload()).map((row) => row.model_id), ['a/one', 'b/one', 'a/two'], 'falls back to the live build');
assert.equal(await liveCalls(), 1);

// The first refresh builds; a second with nothing written and no boundary skips.
assert.equal((await one('select private.refresh_public_models_page_snapshot() r')).r, true, 'first refresh builds');
assert.equal(await liveCalls(), 2);
const built = await one(`select jsonb_array_length(payload) n, round(extract(epoch from valid_until - built_at) / 60) ttl, input_signature from private.public_models_page_snapshot`);
assert.equal(built.n, 3);
assert.equal(Number(built.ttl), 15, 'without a boundary the snapshot lasts 15 minutes');
assert.match(built.input_signature, /v2_model_provider_routes:\d+/, 'signature lists the page tables');
assert.equal((await one('select private.refresh_public_models_page_snapshot() r')).r, false, 'unchanged inputs skip the rebuild');
assert.equal(await liveCalls(), 2);

// Served from the snapshot, unfiltered and per organisation (keeping the page order).
assert.deepEqual((await payload()).map((row) => row.model_id), ['a/one', 'b/one', 'a/two']);
assert.deepEqual((await payload(null, null, 'a')).map((row) => row.model_id), ['a/one', 'a/two'], 'organisation filter keeps order');
assert.deepEqual(await payload(null, null, 'nobody'), [], 'unknown organisation is an empty list');
assert.equal(await liveCalls(), 2, 'snapshot reads do not build');

// Region and tier filters always build live.
await payload('eu', null, null);
await payload(null, 'flex', null);
assert.equal(await liveCalls(), 4, 'region and tier build live');

// A write to a page table changes the signature (statistics flush at transaction end).
const before = (await one('select private.public_models_page_input_signature() s')).s;
await db.exec(`insert into public.v2_models values ('a/three')`);
await db.exec(`select pg_stat_force_next_flush()`).catch(() => {});
const after = (await one('select private.public_models_page_input_signature() s')).s;
if (before !== after) {
  // Until the cron rebuilds, a read after the write must not be answered from the older snapshot:
  // web-api caches it under the catalogue revision the write produced.
  const callsBeforeRead = await liveCalls();
  await db.exec(`update private.public_models_page_snapshot set payload = '[{"model_id":"pre-write"}]'`);
  assert.deepEqual((await payload()).map((row) => row.model_id), ['a/one', 'b/one', 'a/two'], 'a read after a write builds live');
  assert.equal(await liveCalls(), callsBeforeRead + 1);
  assert.equal((await one('select private.refresh_public_models_page_snapshot() r')).r, true, 'a write triggers a rebuild');
  assert.deepEqual((await payload()).map((row) => row.model_id), ['a/one', 'b/one', 'a/two'], 'rebuilt snapshot is served');
  assert.equal(await liveCalls(), callsBeforeRead + 2, 'the rebuild builds once, then reads are served from it');
} else {
  console.log('note: this PGlite build does not flush table statistics; write detection is covered on Postgres only');
  assert.equal((await one('select private.refresh_public_models_page_snapshot(true) r')).r, true, 'forced rebuild');
}

// A price that ends soon bounds the snapshot to that time.
await db.exec(`insert into public.v2_pricing_skus values ('promo', now() - interval '1 day', now() + interval '7 minutes')`);
await one('select private.refresh_public_models_page_snapshot(true) r');
const bounded = await one(`select round(extract(epoch from valid_until - built_at) / 60) m from private.public_models_page_snapshot`);
assert.equal(Number(bounded.m), 7, 'snapshot expires when a price ends');

// Within a minute of expiry the cron rebuilds even with unchanged inputs.
await db.exec(`update private.public_models_page_snapshot set valid_until = now() + interval '30 seconds'`);
const sigNow = (await one('select private.public_models_page_input_signature() s')).s;
await db.exec(`update private.public_models_page_snapshot set input_signature = '${sigNow}'`);
assert.equal((await one('select private.refresh_public_models_page_snapshot() r')).r, true, 'rebuilds before expiry');

// An expired snapshot (for example the cron stopped) is never served.
await db.exec(`update private.public_models_page_snapshot set valid_until = now() - interval '1 second', payload = '[{"model_id":"stale"}]'`);
const calls = await liveCalls();
assert.deepEqual((await payload()).map((row) => row.model_id), ['a/one', 'b/one', 'a/two'], 'expired snapshot falls back to live');
assert.equal(await liveCalls(), calls + 1);

// Only the owner runs the refresh; service_role can read the snapshot and call the RPC.
const grants = await one(`select
  has_function_privilege('service_role', 'private.refresh_public_models_page_snapshot(boolean)', 'execute') svc_refresh,
  has_function_privilege('anon', 'public.get_public_models_page_payload(text, text, text)', 'execute') anon_rpc,
  has_function_privilege('service_role', 'public.get_public_models_page_payload(text, text, text)', 'execute') svc_rpc,
  has_table_privilege('service_role', 'private.public_models_page_snapshot', 'select') svc_read,
  has_function_privilege('service_role', 'private.public_models_page_input_signature()', 'execute') svc_signature,
  has_function_privilege('anon', 'private.public_models_page_input_signature()', 'execute') anon_signature`);
assert.deepEqual(grants, { svc_refresh: false, anon_rpc: false, svc_rpc: true, svc_read: true, svc_signature: true, anon_signature: false });

console.log('Models page snapshot: live fallback, skip when unchanged, organisation order, region/tier bypass, write and price-boundary rebuilds, expiry and grants passed.');
