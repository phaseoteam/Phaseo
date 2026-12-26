import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
const { PGlite } = await import(process.env.PGLITE_MODULE ?? '@electric-sql/pglite');
// Table files carry the MFA and OAuth-client policies (require_mfa_for_data_api, refuse_oauth_client_writes); these fixtures don't load their helpers.
const MFA_SATISFIED_STUB = "create or replace function public.mfa_satisfied() returns boolean language sql stable as 'select true'; create or replace function public.request_is_oauth_client() returns boolean language sql stable as 'select false';";
const db = new PGlite();
const read = (path) => readFile(new URL(path, import.meta.url), 'utf8');
const migrationPath = '../migrations/20261027224949_store_sdk_client_fields_on_request_facts.sql';
// The newest full definition of ingest_v2_gateway_request, then the migration that patches its
// attempts insert in place. Together they must match the declarative schema.
const latestMigrationPath = '../migrations/20261104152910_pricing_lines_record_charged_sku_meter.sql';
const attemptHealthMigrationPath = '../migrations/20261104163425_provider_attempt_health_classes.sql';
const attemptReasonMigrationPath = '../migrations/20261104194200_provider_attempt_health_reasons.sql';
const attemptDetailMigrationPath = '../migrations/20261109123943_v2_request_attempts_upstream_detail.sql';
const attemptErrorTypeMigrationPath = '../migrations/20261109155651_v2_request_attempts_upstream_error_type.sql';
const schemaPath = '../schemas/public/functions/ingest_v2_gateway_request.sql';
const workspace = '40000000-0000-4000-8000-000000000001';
const functionBody = (sql) => {
  const start = sql.indexOf('$function$') + '$function$'.length;
  return sql.slice(start, sql.indexOf('$function$', start)).replaceAll('\r\n', '\n');
};
try {
  const migration = await read(migrationPath);
  const latestMigration = await read(latestMigrationPath);
  const desired = await read(schemaPath);
  assert.ok(migration.includes('\nSET local check_function_bodies = off;\n'));

  for (const path of ['./fixtures/staged-reporting-before.sql',
    '../migrations/20261009114400_exclude_staged_models_from_public_reporting.sql',
    '../migrations/20261009114619_align_staged_reporting_function_definitions.sql']) {
    await db.exec(await read(path));
  }
  await db.exec(`
    alter table v2_request_facts alter column request_event_id set default gen_random_uuid();
    create table v2_model_aliases(alias_slug text, model_slug text, enabled boolean);
    insert into v2_models(model_slug,hidden,status,released_at,updated_at) values
      ('fixture/model',false,'active','2026-08-01','2026-10-01');
    insert into v2_model_provider_routes(provider_model_id,model_slug,provider_slug,provider_model_slug,
      status,routing_enabled,access_scope,phaseo_status,is_stealth,provider_availability_status,updated_at) values
      ('fixture:model','fixture/model','fixture','model','active',true,'public','enabled',false,'available','2026-10-01');
  `);
  await db.exec(migration);
  await db.exec(latestMigration);
  await db.exec(await read(attemptHealthMigrationPath));
  await db.exec(await read(attemptReasonMigrationPath));
  await db.exec(await read(attemptDetailMigrationPath));
  await db.exec(await read(attemptErrorTypeMigrationPath));
  await db.exec(await read('../migrations/20261226203100_sync_background_response_facts.sql'));
  const installed = (await db.query(
    "select pg_get_functiondef('public.ingest_v2_gateway_request(jsonb)'::regprocedure) def")).rows[0].def;
  assert.equal(functionBody(installed), functionBody(desired), 'installed ingest body must match the declarative schema');
  await db.exec(`create function public.is_workspace_member(uuid) returns boolean language sql as 'select false';`);
  await db.exec(MFA_SATISFIED_STUB);
  await db.exec(await read('../schemas/public/tables/v2_request_routing_decisions.sql'));
  await db.exec(await read('../schemas/public/tables/v2_request_routing_traces.sql'));
  const withRouting = await read('../schemas/public/functions/ingest_v2_gateway_request_with_routing.sql');
  await db.exec(withRouting.slice(0, withRouting.indexOf('$function$;') + '$function$;'.length));

  const event = (id, overrides = {}) => ({
    workspace_id: workspace, request_id: id, occurred_at: '2026-10-27T12:00:00Z',
    requested_model_input: 'fixture/model', routed_model_slug: 'fixture/model',
    provider: 'fixture', provider_model_id: 'fixture:model', success: true, status_code: 200,
    safe_metadata: { testing_mode: false },
    attempts: [{ provider: 'fixture', provider_model_id: 'fixture:model', provider_api_model_id: 'model', success: true }],
    ...overrides,
  });
  const ingest = async (fn, value) => (await db.query(
    `select ${fn}($1::jsonb) id`, [JSON.stringify(value)])).rows[0].id;
  const fields = async (id) => (await db.query(
    'select sdk_name, sdk_version, client_version from v2_request_facts where workspace_id=$1 and request_id=$2',
    [workspace, id])).rows[0];

  // Official SDK request: all three fields land on the fact row.
  await ingest('ingest_v2_gateway_request', event('sdk', {
    sdk_name: 'phaseo-typescript', sdk_version: '2.2.0', client_version: '2.2.0' }));
  assert.deepEqual(await fields('sdk'), {
    sdk_name: 'phaseo-typescript', sdk_version: '2.2.0', client_version: '2.2.0' });

  // Non-SDK client: the gateway sends null SDK fields and only a client version.
  await ingest('ingest_v2_gateway_request', event('curl', {
    sdk_name: null, sdk_version: null, client_version: '8.18.0' }));
  assert.deepEqual(await fields('curl'), { sdk_name: null, sdk_version: null, client_version: '8.18.0' });

  // Missing keys, empty and whitespace-only strings become null; values are trimmed and capped.
  await ingest('ingest_v2_gateway_request', event('missing'));
  assert.deepEqual(await fields('missing'), { sdk_name: null, sdk_version: null, client_version: null });
  await ingest('ingest_v2_gateway_request', event('blank', {
    sdk_name: '', sdk_version: '   ', client_version: ` ${'9'.repeat(200)} ` }));
  assert.deepEqual(await fields('blank'), { sdk_name: null, sdk_version: null, client_version: '9'.repeat(128) });

  // Idempotent retries refresh the fields rather than keeping stale values.
  await ingest('ingest_v2_gateway_request', event('sdk', {
    sdk_name: 'phaseo-typescript', sdk_version: '2.2.1', client_version: '2.2.1' }));
  assert.deepEqual(await fields('sdk'), {
    sdk_name: 'phaseo-typescript', sdk_version: '2.2.1', client_version: '2.2.1' });
  assert.equal((await db.query('select count(*)::int n from v2_request_facts where request_id=$1', ['sdk'])).rows[0].n, 1);

  // The routing variant the gateway calls first passes the fields through.
  await ingest('ingest_v2_gateway_request_with_routing', event('routed', {
    sdk_name: 'phaseo-agent-typescript', sdk_version: '0.3.0', client_version: '0.3.0',
    routing_decisions: [], routing_trace: {} }));
  assert.deepEqual(await fields('routed'), {
    sdk_name: 'phaseo-agent-typescript', sdk_version: '0.3.0', client_version: '0.3.0' });

  // Pricing lines record the SKU meter the gateway charged with, not the newest SKU on the route.
  const standardSku = '50000000-0000-4000-8000-000000000001';
  const batchSku = '50000000-0000-4000-8000-000000000002';
  const standardMeter = '60000000-0000-4000-8000-000000000001';
  const batchMeter = '60000000-0000-4000-8000-000000000002';
  await db.exec(`
    insert into v2_pricing_skus(sku_id,provider_model_id,version,operation,status,effective_from,service_tier_slug) values
      ('${standardSku}','fixture:model',1,'text.generate','active','2026-01-01','standard'),
      ('${batchSku}','fixture:model',2,'text.generate','active','2026-01-01','batch');
    insert into v2_pricing_sku_meters(sku_meter_id,sku_id,meter_key) values
      ('${standardMeter}','${standardSku}','output_tokens'),
      ('${batchMeter}','${batchSku}','output_tokens');
  `);
  const line = (overrides = {}) => ({ meter_key: 'output_tokens', quantity: 10, unit: 'token',
    unit_price_nanos: 500, charged_nanos: 5000, ...overrides });
  const recordedMeters = async (id) => (await db.query(
    `select pricing.meter_key, pricing.sku_id::text, pricing.sku_meter_id::text
       from v2_request_pricing_lines pricing
       join v2_request_facts fact using (request_event_id)
      where fact.workspace_id=$1 and fact.request_id=$2 order by pricing.meter_key`,
    [workspace, id])).rows;

  await ingest('ingest_v2_gateway_request', event('charged-meter', {
    pricing_lines: [line({ sku_meter_id: standardMeter })] }));
  assert.deepEqual(await recordedMeters('charged-meter'), [
    { meter_key: 'output_tokens', sku_id: standardSku, sku_meter_id: standardMeter }]);

  // Older gateways send no meter id, and a malformed or mismatched id is ignored: fall back to
  // the newest active SKU on the route that has the meter.
  for (const [id, overrides] of [['no-meter', {}], ['bad-meter', { sku_meter_id: 'rule-fee' }],
    ['other-meter-key', { sku_meter_id: standardMeter, meter_key: 'input_tokens' }]]) {
    await ingest('ingest_v2_gateway_request', event(id, { pricing_lines: [line(overrides)] }));
  }
  assert.deepEqual(await recordedMeters('no-meter'), [
    { meter_key: 'output_tokens', sku_id: batchSku, sku_meter_id: batchMeter }]);
  assert.deepEqual(await recordedMeters('bad-meter'), [
    { meter_key: 'output_tokens', sku_id: batchSku, sku_meter_id: batchMeter }]);
  assert.deepEqual(await recordedMeters('other-meter-key'), [
    { meter_key: 'input_tokens', sku_id: null, sku_meter_id: null }]);

  // Exercise the real attachment trigger and both ingest entry points.
  await db.exec(await read('../schemas/public/functions/attach_v2_request_fact_to_gateway_request.sql'));
  await db.exec(`
    create trigger attach_fact before insert on v2_request_facts
      for each row execute function attach_v2_request_fact_to_gateway_request();
    insert into gateway_requests(id, workspace_id, request_id, created_at, endpoint, usage, cost_nanos,
      usage_input_tokens, usage_cached_read_tokens, usage_output_tokens, usage_reasoning_tokens, pricing_lines)
    values (gen_random_uuid(), '${workspace}', 'bg', now(), 'responses',
      '{"background_response":true,"background_status":"completed"}', 700, 100, 20, 10, 4,
      '[{"dimension":"output_tokens","quantity":10,"line_nanos":700,"rule_id":"${standardMeter}"}]');
  `);
  const sync = async () => (await db.query(`
    select upsert_gateway_request_into_workspace_usage_rollup(id, created_at, workspace_id) ok
    from gateway_requests where request_id='bg'`)).rows[0].ok;
  assert.equal(await sync(), false);
  const queued = event('bg', { endpoint: 'responses', cost_nanos: 0, usage_meters: [
    { meter_key: 'output_tokens', modality: 'text', unit: 'tokens', quantity: 1, sequence: 9 },
  ] });
  const bg = await ingest('ingest_v2_gateway_request_with_routing', queued);
  const checkFinal = async () => {
    const { rows } = await db.query(`
      select f.cost_nanos, o.status, (select sum(charged_nanos)::int from v2_request_pricing_lines
        where request_event_id=f.request_event_id) charged
      from v2_request_facts f join v2_analytics_outbox o using(request_event_id)
      where f.request_event_id=$1`, [bg]);
    assert.deepEqual(rows, [{ cost_nanos: 700, status: 'pending', charged: 700 }]);
    assert.deepEqual((await db.query(`
      select meter_key, quantity::int from v2_request_usage where request_event_id=$1 order by meter_key`,
      [bg])).rows.map(row => Object.values(row)), [
      ['cached_input_tokens', 20], ['input_tokens', 100], ['output_tokens', 10], ['reasoning_tokens', 4],
    ]);
  };
  await checkFinal();
  await db.query('update v2_request_facts set cost_nanos=0 where request_event_id=$1', [bg]);
  assert.equal(await sync(), true);
  assert.equal(await sync(), true);
  await checkFinal();
  assert.equal(await ingest('ingest_v2_gateway_request', queued), bg);
  await checkFinal();
  console.log('SDK name, SDK version and client version are stored on v2_request_facts');
  console.log('Pricing lines record the charged SKU meter, falling back to the newest SKU with the meter');
} finally { await db.close(); }
