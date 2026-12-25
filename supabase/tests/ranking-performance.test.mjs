import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
const { PGlite } = await import(process.env.PGLITE_MODULE ?? '@electric-sql/pglite');

const read = async path => (await readFile(new URL(path, import.meta.url), 'utf8')).split('GRANT EXECUTE')[0].trim();
const migration = await read('../migrations/20261224203806_ranking_performance_percentiles.sql');
assert.equal(migration, [
  await read('../schemas/public/functions/get_public_model_performance.sql'),
  await read('../schemas/public/functions/get_public_model_rankings.sql'),
].join('\n\n'));

const db = new PGlite();
try {
  await db.exec(`
    begin;
    set time zone 'Pacific/Auckland';
    create role anon;
    create table v2_model_provider_routes(provider_model_id text primary key, provider_slug text);
    insert into v2_model_provider_routes values ('a','provider'), ('b','provider');
    create table v2_request_facts(request_event_id int, occurred_at timestamptz, requested_model_slug text,
      routed_model_slug text, provider_model_id text, latency_ms int, throughput numeric,
      success boolean default true, cost_nanos bigint default 100000, public_reporting_allowed boolean default true);
    create function public_reporting_route_is_visible(text,text) returns boolean language sql as $$ select $1 <> 'hidden' $$;
    create role authenticated;
    create role service_role;
    create table reporting_usage_daily(rollup_id int, usage_date date, model_slug text, provider_model_id text,
      requests bigint, successful_requests bigint);
    create table v2_public_usage_daily_meters(rollup_id int, meter_key text, quantity numeric);
    insert into reporting_usage_daily values (1,current_date,'sample','a',3,2);
    insert into v2_request_facts values
      (1,now()-interval '24 hours','alias','sample','a',100,5),
      (2,now()-interval '1 hour','sample',null,'a',100,10),
      (3,now()-interval '1 minute','sample',null,'b',10000,900),
      (4,now()-interval '24 hours 1 microsecond','sample',null,'a',1,1),
      (5,now(),'sample',null,'a',1,1),
      (6,now()-interval '1 hour','hidden',null,'a',1,1),
      (7,now()-interval '1 hour','sample',null,'a',1,1),
      (8,now()-interval '1 hour','missing',null,'a',null,null);
    update v2_request_facts set success = false where request_event_id = 3;
    update v2_request_facts set public_reporting_allowed = false where request_event_id = 7;
    create function public_decision_only_models() returns table(model_slug text) language sql as $$ select 'excluded'::text $$;
  `);
  await db.exec(await read('../schemas/public/views/reporting_request_facts.sql'));
  await db.exec(migration);
  await db.exec(await read('../schemas/public/functions/get_public_fastest_models.sql'));
  assert.deepEqual((await db.query('select median_latency_ms, median_throughput from get_public_model_rankings()')).rows,
    [{ median_latency_ms: null, median_throughput: null }]);
  await db.exec('set role anon');
  const rows = async sql => (await db.query(sql)).rows;
  const [sample, missing] = await rows('select * from get_public_model_performance()');
  assert.deepEqual(sample, {
    model_id: 'sample', provider: 'provider', requests: 3, cost_per_1m_tokens: '0',
    median_latency_ms: '100', p95_latency_ms: '9010', median_throughput: '10', success_rate: '0.6667',
  });
  assert.equal(missing.median_latency_ms, null);
  assert.equal(missing.p95_latency_ms, null);
  assert.equal(missing.median_throughput, null);
  assert.deepEqual(await rows('select * from get_public_model_performance(24,4)'), []);
  await db.exec("reset role; set time zone 'UTC'");
  assert.deepEqual(await rows('select * from get_public_fastest_models(1,100)'), [sample]);
  assert.deepEqual(await rows('select requests from get_public_model_performance(25,4)'), [{ requests: 4 }]);
} finally {
  await db.close();
}
