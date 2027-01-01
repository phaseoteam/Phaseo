// Run with PGLITE_MODULE pointing to @electric-sql/pglite's dist/index.js.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const { PGlite } = await import(process.env.PGLITE_MODULE ?? '@electric-sql/pglite');
const db = new PGlite();
const read = (path) => readFile(new URL(path, import.meta.url), 'utf8');

try {
  await db.exec(`begin; set timezone = 'UTC';
    create role anon; create role authenticated; create role service_role;
    create schema private;
    create sequence resolver_calls;
    create table private.v2_rpc_gateway_requests_compat (
      canonical_model_id text, model_id text, provider text, usage jsonb,
      throughput numeric, latency_ms numeric, created_at timestamptz default now()
    );
    create table private.v2_rpc_models_compat (
      model_id text primary key, name text, release_date date, retirement_date date,
      status text, input_types text, output_types text, organisation_id text, hidden boolean
    );
    create table private.v2_rpc_routes_compat (
      provider_api_model_id text primary key, model_id text, api_model_id text,
      provider_id text, provider_model_slug text, is_active_gateway boolean,
      input_modalities text[], output_modalities text[], quantization_scheme text,
      context_length integer, max_output_tokens integer, effective_from timestamptz,
      effective_to timestamptz, updated_at timestamptz
    );
    create table private.v2_rpc_capabilities_compat (
      provider_api_model_id text, capability_id text, params jsonb, status text,
      max_input_tokens integer, max_output_tokens integer
    );
    create table private.v2_rpc_labs_compat (organisation_id text, name text);
    create table private.v2_rpc_providers_compat (api_provider_id text, api_provider_name text, link text);
    create table private.v2_rpc_pricing_compat (
      model_key text, meter text, unit text, unit_size numeric, price_per_unit numeric,
      pricing_plan text, effective_from timestamptz, effective_to timestamptz
    );
    create table public.v2_model_aliases (alias_slug text, model_slug text, enabled boolean);
    insert into private.v2_rpc_models_compat (model_id,name,hidden,organisation_id)
      values ('model-a','A',false,'lab'), ('model-b','B',false,'lab'),
        ('model-empty','Empty',false,'lab'), ('model-hidden','Hidden',true,'lab');
    insert into private.v2_rpc_labs_compat values ('lab','Lab');
    insert into private.v2_rpc_providers_compat values ('provider-a','Provider A','https://a.example'),
      ('provider-b','Provider B','https://b.example');
    insert into public.v2_model_aliases values ('alias-a','model-a',true),
      ('alias-b','model-b',true), ('disabled-alias','model-b',false);
    insert into private.v2_rpc_routes_compat
      (provider_api_model_id,model_id,api_model_id,provider_id,provider_model_slug,is_active_gateway,updated_at)
      values ('route-a','model-a','shared-api','provider-a','legacy-slug',true,now()),
        ('route-a-free','model-a','model-a:free','provider-a','free-slug',true,now()),
        ('route-b','model-b','shared-api','provider-b','other-slug',true,now()),
        ('route-empty','model-empty','empty-api','provider-a','empty-slug',true,now()),
        ('route-hidden','model-hidden','hidden-api','provider-a','hidden-slug',true,now()),
        ('route-fallback',null,'unmapped-api','provider-a','unmapped-slug',true,now());
    insert into private.v2_rpc_capabilities_compat
      select provider_api_model_id,'text.generate','{}','active',10000,1000
      from private.v2_rpc_routes_compat;
    insert into private.v2_rpc_capabilities_compat values ('route-a','embeddings','{}','active',8000,null);
    insert into private.v2_rpc_pricing_compat values
      ('provider-a:shared-api:text.generate','input_tokens','token',1000000,2,'standard',null,null),
      ('provider-a:shared-api:text.generate','output_tokens','token',1000000,4,'standard',null,null),
      ('provider-a:shared-api:text.generate','input_tokens','token',1000000,999,'standard',null,now()-interval '1 day'),
      ('provider-a:model-a:free:text.generate','input_tokens','token',1000000,0,'standard',null,null);
    insert into private.v2_rpc_gateway_requests_compat
      (canonical_model_id,model_id,provider,usage,throughput,latency_ms) values
      (null,'alias-a','provider-a','{"total_tokens":100}',10,100),
      ('','alias-a','provider-a','{"total_tokens":200}',20,null),
      (null,'shared-api','provider-a','{"input_tokens":10,"output_tokens":20}',null,200),
      ('model-a','alias-b','provider-b','{"total_tokens":7}',40,400),
      (null,'legacy-slug','provider-a','{"total_tokens":9}',0,0),
      (null,'route-a','provider-a','{"total_tokens":11}',15,250),
      (null,'alias-a',null,'{"total_tokens":13}',25,300),
      (null,'alias-a','','{"total_tokens":17}',null,350),
      (null,'alias-a','unknown','{"total_tokens":19}',35,null),
      ('model-a','model-a','provider-a','{"total_tokens":23}',65,500),
      (null,'shared-api','provider-b','{"total_tokens":5}',null,null),
      (null,'hidden-slug','provider-a','{"total_tokens":50}',80,700),
      (null,'unmapped-api','provider-a','{"total_tokens":31}',null,null),
      (null,'disabled-alias','provider-a','{"total_tokens":999}',99,999),
      (' ','alias-a','provider-a','{"total_tokens":999}',99,999),
      (null,null,'provider-a',null,null,null),
      (null,'','provider-a','{}',null,null);
    insert into private.v2_rpc_gateway_requests_compat
      (model_id,provider,usage,created_at) values
      ('alias-b','provider-b','{"total_tokens":11}',now()-interval '7 days'),
      ('alias-a','provider-a','{"total_tokens":999}',now()-interval '7 days 1 microsecond');
  `);

  // Instrument the actual resolver, without changing its lookup rules.
  const resolver = (await read('../schemas/public/functions/resolve_public_model_id.sql'))
    .replace(/\nbegin\r?\n/, '\nbegin\n  perform nextval(\'public.resolver_calls\');\n');
  assert.match(resolver, /perform nextval/);
  await db.exec(resolver);
  await db.exec(await read('../schemas/public/functions/gateway_usage_total_tokens.sql'));
  await db.exec((await read('./fixtures/monitor-model-rows-before.sql'))
    .replaceAll('get_monitor_model_rows', 'monitor_model_rows_before'));
  await db.exec(await read('../schemas/public/tables/public_monitor_weekly_usage.sql'));
  await db.exec(await read('../schemas/private/tables/website_revisions.sql'));
  await db.exec(await read('../schemas/private/functions/bump_website_revision.sql'));
  await db.exec(await read('../schemas/private/tables/public_read_snapshots.sql'));
  await db.exec(`
    create table public.v2_models as
      select model_id model_slug, hidden, 'MIT'::text license from private.v2_rpc_models_compat;
    create table public.v2_providers(provider_slug text, status text);
    insert into public.v2_providers values ('provider-a','active'), ('provider-b','external');
    create table public.v2_model_provider_routes as
      select provider_api_model_id provider_model_id, false is_stealth, '{}'::jsonb metadata,
        effective_from, effective_to from private.v2_rpc_routes_compat;
    create table public.v2_pricing_skus(effective_from timestamptz, effective_to timestamptz);
    create table public.provider_catalog_sources(last_success_at timestamptz);
    create function public.get_v2_provider_region_map(text[]) returns table(provider_slug text, regions text[])
      language sql as $$select 'provider-a', array['eu']$$;
    create table private.public_models_page_snapshot(singleton boolean, payload jsonb, valid_until timestamptz, input_signature text);
    create function private.public_models_page_input_signature() returns text language sql as $$select 'current'$$;
    create function public.get_public_models_page_payload_live(text,text,text) returns jsonb language sql as $$select '["live"]'::jsonb$$;
  `);
  await db.exec(await read('../migrations/20261231093000_optimise_monitor_snapshots.sql'));

  // Until the first refresh, catalogue rows still load without usage totals.
  const unrefreshed = await db.query('select * from public.get_monitor_model_rows(false)');
  const unrefreshedBaseline = await db.query('select * from public.monitor_model_rows_before(false)');
  assert.equal(unrefreshed.rows.length, unrefreshedBaseline.rows.length);
  assert(unrefreshed.rows.every((row) => row.weekly_tokens_model === null && row.weekly_tokens_model_provider === null));
  const withoutUsage = ({ weekly_tokens_model, weekly_tokens_model_provider, weekly_throughput_model, weekly_latency_model, ...row }) => row;
  assert.deepEqual(unrefreshed.rows.map(withoutUsage), unrefreshedBaseline.rows.map(withoutUsage), 'Catalogue fields do not depend on usage');

  const measuredRows = async (name, includeHidden) => {
    await db.exec('alter sequence resolver_calls restart with 1');
    const start = performance.now();
    // The raw scan now happens in the scheduled refresh; time both together.
    if (name === 'get_monitor_model_rows') await db.exec('select public.refresh_public_monitor_weekly_usage()');
    const result = await db.query(`select * from public.${name}($1)`, [includeHidden]);
    const elapsed = performance.now() - start;
    const count = await db.query('select case when is_called then last_value else 0 end as calls from resolver_calls');
    return { rows: result.rows, calls: Number(count.rows[0].calls), elapsed };
  };
  let groupedCalls;
  for (const includeHidden of [false, true]) {
    const before = await measuredRows('monitor_model_rows_before', includeHidden);
    const after = await measuredRows('get_monitor_model_rows', includeHidden);
    if (includeHidden) groupedCalls = after.calls;
    assert.deepEqual(after.rows, before.rows, `All output fields, hidden=${includeHidden}`);
    const model = after.rows.find((row) => row.provider_api_model_id === 'route-a' && row.capability_id === 'text.generate');
    assert.equal(Number(model.weekly_tokens_model), 429);
    assert.equal(Number(model.weekly_tokens_model_provider), 373);
    assert.equal(Number(model.weekly_throughput_model), 26.25);
    assert.equal(Number(model.weekly_latency_model), 263);
    assert.equal(Number(model.input_price), 2);
    assert.equal(Number(model.output_price), 4);
    const empty = after.rows.find((row) => row.model_id === 'model-empty');
    assert.equal(empty.weekly_tokens_model, null);
    assert.equal(empty.weekly_throughput_model, null);
    assert.equal(empty.weekly_latency_model, null);
    assert.equal(after.rows.some((row) => row.model_id === 'model-hidden'), includeHidden);
    const boundary = after.rows.find((row) => row.model_id === 'model-b');
    assert.equal(Number(boundary.weekly_tokens_model), 16);
    assert.equal(boundary.weekly_throughput_model, null);
    const free = after.rows.find((row) => row.provider_api_model_id === 'route-a-free');
    assert.equal(free.is_free_variant, true);
    assert.equal(Number(free.input_price), 0);
  }

  // An uneven distribution catches averaging group averages or counts of NULLs.
  await db.exec(`insert into private.v2_rpc_gateway_requests_compat
    (model_id,provider,usage,throughput,latency_ms)
    select case when i%10=0 then 'legacy-slug' else 'alias-a' end, 'provider-a',
      case when i%3=0 then '{}'::jsonb else '{"total_tokens":3}'::jsonb end,
      case when i%4=0 then null else i%101 end,
      case when i%7=0 then null else i%1001 end
    from generate_series(1,20000) i;
    insert into private.v2_rpc_gateway_requests_compat
      (canonical_model_id,model_id,provider,usage) values ('model-empty','empty-api','provider-a','{}');
  `);
  const before = await measuredRows('monitor_model_rows_before', true);
  const after = await measuredRows('get_monitor_model_rows', true);
  assert.deepEqual(after.rows, before.rows, 'Large uneven groups preserve every output field');
  assert(before.calls >= 20000, `Baseline resolves each request (${before.calls})`);
  assert.equal(after.calls, groupedCalls, 'Adding 20,000 requests with existing identifiers adds no model lookups');
  const zero = after.rows.find((row) => row.model_id === 'model-empty');
  assert.equal(Number(zero.weekly_tokens_model), 0);
  assert.equal(zero.weekly_throughput_model, null);
  const privileges = await db.query(`select
    has_function_privilege('anon','public.get_monitor_model_rows(boolean)','execute') as anon,
    has_function_privilege('authenticated','public.get_monitor_model_rows(boolean)','execute') as authenticated,
    has_function_privilege('service_role','public.get_monitor_model_rows(boolean)','execute') as service_role`);
  assert.deepEqual(privileges.rows, [{ anon: false, authenticated: false, service_role: true }]);
  const snapshotPrivileges = await db.query(`select
    has_function_privilege('anon','public.refresh_public_monitor_weekly_usage()','execute') as anon_refresh,
    has_function_privilege('authenticated','public.refresh_public_monitor_weekly_usage()','execute') as authenticated_refresh,
    has_table_privilege('anon','public.public_monitor_weekly_usage','select') as anon_select,
    has_table_privilege('authenticated','public.public_monitor_weekly_usage','select') as authenticated_select,
    has_table_privilege('service_role','public.public_monitor_weekly_usage','select') as service_role_select,
    has_table_privilege('service_role','public.public_monitor_weekly_usage','delete') as service_role_delete`);
  assert.deepEqual(snapshotPrivileges.rows, [{
    anon_refresh: false, authenticated_refresh: false, anon_select: false,
    authenticated_select: false, service_role_select: true, service_role_delete: false,
  }]);

  // Reads serve the last snapshot; new requests appear after the next refresh.
  const snapshotTokens = Number(after.rows.find((row) => row.provider_api_model_id === 'route-a' && row.capability_id === 'text.generate').weekly_tokens_model);
  await db.exec(`insert into private.v2_rpc_gateway_requests_compat
    (canonical_model_id,model_id,provider,usage) values ('model-a','model-a','provider-a','{"total_tokens":1000}')`);
  const stale = await db.query(`select weekly_tokens_model from public.get_monitor_model_rows(false)
    where provider_api_model_id = 'route-a' and capability_id = 'text.generate'`);
  assert.equal(Number(stale.rows[0].weekly_tokens_model), snapshotTokens);
  await db.exec('select public.refresh_public_monitor_weekly_usage()');
  const refreshed = await db.query(`select weekly_tokens_model from public.get_monitor_model_rows(false)
    where provider_api_model_id = 'route-a' and capability_id = 'text.generate'`);
  assert.equal(Number(refreshed.rows[0].weekly_tokens_model), snapshotTokens + 1000);

  // The compat view aggregates numeric meter quantities, so usage arrives as "406.000000000000".
  const totals = await db.query(`select
    public.gateway_usage_total_tokens(jsonb_build_object('input_tokens', 406.000000000000::numeric, 'output_tokens', 94.000000000000::numeric)) as decimals,
    public.gateway_usage_total_tokens('{"input_tokens":"406.000000000000","reasoning_tokens":"10.000000000000"}') as decimal_strings,
    public.gateway_usage_total_tokens('{"total_tokens":"12"}') as integer_string,
    public.gateway_usage_total_tokens('{"total_tokens":"-5","input_tokens":"1e3","output_tokens":"abc"}') as invalid`);
  assert.deepEqual(totals.rows, [{ decimals: 500, decimal_strings: 416, integer_string: 12, invalid: 0 }]);
  await db.exec(`insert into private.v2_rpc_gateway_requests_compat (canonical_model_id,model_id,provider,usage)
    select 'model-a','model-a','provider-a', jsonb_object_agg(meter, quantity)
    from (values ('input_tokens', 406.000000000000::numeric), ('output_tokens', 94.000000000000::numeric)) usage(meter, quantity)`);
  await db.exec('select public.refresh_public_monitor_weekly_usage()');
  const decimalRefresh = await db.query(`select weekly_tokens_model from public.get_monitor_model_rows(false)
    where provider_api_model_id = 'route-a' and capability_id = 'text.generate'`);
  assert.equal(Number(decimalRefresh.rows[0].weekly_tokens_model), snapshotTokens + 1500, 'Decimal meter quantities count towards weekly tokens');
  const scalar = async sql => (await db.query('select ' + sql + ' as value')).rows[0].value;
  await db.exec(`
    insert into private.public_models_page_snapshot values (true,
      '[{"organisation_id":"a","id":3},{"organisation_id":"b"},{"organisation_id":"a","id":1},{}]',
      now()+interval '1 minute','current');
    update private.v2_rpc_capabilities_compat set params =
      jsonb_build_object('description', E'Supports web\\nsearch and structured\\noutputs', 'properties',
        '{"tools":{}, "reasoning":{}}'::jsonb) where provider_api_model_id='route-a';
    update private.v2_rpc_capabilities_compat set status='internal_testing' where provider_api_model_id='route-empty';
    update private.v2_rpc_routes_compat set model_id='model-b:free' where provider_api_model_id='route-a-free';
    insert into public.v2_models values ('model-b:free',false,'unknown');
  `);
  const page = (args = '') => scalar('public.get_public_models_page_payload(' + args + ')');
  assert.equal((await page()).length, 4);
  assert.deepEqual((await page("null,null,'a'")).map(r => r.id), [3,1]);
  assert.deepEqual(await page("null,null,'missing'"), []);
  assert.deepEqual(await page("'us'"), ['live']);
  assert.deepEqual(await page("null,'tier'"), ['live']);
  await db.exec("update private.public_models_page_snapshot set input_signature='stale'");
  assert.deepEqual(await page(), ['live']);
  await db.exec("update private.public_models_page_snapshot set input_signature='current', valid_until=now()");
  assert.deepEqual(await page(), ['live']);

  // Compare the complete ordered wire response with the previously shipped builder.
  await db.exec((await read('../migrations/20261230154000_compact_monitor_snapshot.sql'))
    .replaceAll('get_public_read_snapshot', 'previous_snapshot'));
  const compact = () => scalar("public.get_public_read_snapshot('monitor_compact')");
  const expected = await scalar("public.previous_snapshot('monitor_compact')");
  await db.exec('truncate private.public_read_snapshots');
  const current = await compact();
  assert.deepEqual(current, expected);
  assert.deepEqual(current.map(r => r.provider_api_model_id), ['route-a','route-a','route-a-free','route-fallback']);
  assert.deepEqual(current[0].features, ['reasoning','structured_outputs','tools','web_search']);
  assert.equal(current[2].model_license, 'MIT', 'inherit from external base');
  const revision = () => scalar("public.get_public_read_revision('monitor')");
  const initial = await revision();
  const catalogueId = () => scalar("(select ctid::text from private.public_read_snapshots where kind='monitor_catalogue')");
  const original = await catalogueId();
  const refresh = () => db.exec('select public.refresh_public_monitor_weekly_usage()');
  const tuples = () => scalar('(select array_agg(ctid::text order by model_id,provider_id) from public.public_monitor_weekly_usage)');
  const beforeRefresh = await tuples();
  await refresh();
  assert.deepEqual(await tuples(), beforeRefresh);
  assert.equal(await revision(), initial);
  await db.exec("delete from private.v2_rpc_gateway_requests_compat");
  await refresh();
  assert.notEqual(await revision(), initial);
  assert.equal(await tuples(), null);
  assert((await compact()).every(row => !('weekly_tokens_model' in row)));
  assert.equal(await catalogueId(), original, 'usage-only rebuild reuses static data');
  await db.exec(`
    update public.v2_model_provider_routes set is_stealth=true where provider_model_id='route-b';
    select private.bump_website_revision('pricing_all','');
  `);
  assert((await compact()).some(row => row.provider_api_model_id === 'route-b' && row.is_stealth));
  assert.notEqual(await catalogueId(), original);
  await db.exec(`
    update public.v2_model_provider_routes set is_stealth=false, metadata='{"external_routing_override":true}'
      where provider_model_id='route-b';
    select private.bump_website_revision('monitor','');
  `);
  assert((await compact()).some(row => row.provider_api_model_id === 'route-b' && !row.is_stealth));
  assert.equal(await scalar("has_table_privilege('anon','private.monitor_catalogue','select')"), false);
  assert.equal(await scalar("has_table_privilege('authenticated','private.monitor_catalogue','select')"), false);
  // Exercise a TOAST-sized catalogue and the usage-only merge under low work_mem.
  await db.exec(`
    set local work_mem='1MB';
    update private.public_read_snapshots set payload=(
      select jsonb_agg(jsonb_build_object('model_id','model-a','provider_id','provider-a',
        'ordinal', i, 'name',repeat(md5(i::text),32)) order by i)
      from generate_series(1,6200) i
    ) where kind='monitor_catalogue';
    insert into private.v2_rpc_gateway_requests_compat(canonical_model_id,provider,usage)
      values ('model-a','provider-a','{"total_tokens":42}');
  `);
  await refresh();
  assert.equal(await scalar(`(select count(*) from jsonb_array_elements(
    public.get_public_read_snapshot('monitor_compact')) with ordinality t(item, i)
    where (item->>'ordinal')::int = i and item->>'weekly_tokens_model_provider' = '42'
      and item->>'weekly_tokens_model' = '42')`), 6200);
  await db.exec("update private.public_read_snapshots set built_at=now()-interval '2 hours'");
  assert.deepEqual(await compact().then(rows => rows.map(r => r.provider_api_model_id)),
    ['route-a','route-a','route-a-free','route-b','route-fallback']);
  console.log('Compact monitor parity, cache reuse, visibility, incremental refresh and organisation filters passed');
  console.log(JSON.stringify({
    cases: 'All columns equivalent; aliases, providers, visibility, pricing, weighted averages, NULLs, zero totals, 7-day boundary, snapshot refresh and grants passed',
    resolverCallsBefore: before.calls, resolverCallsAfter: after.calls,
    localMillisecondsBefore: Math.round(before.elapsed), localMillisecondsAfter: Math.round(after.elapsed),
  }, null, 2));
} finally {
  await db.close();
}
