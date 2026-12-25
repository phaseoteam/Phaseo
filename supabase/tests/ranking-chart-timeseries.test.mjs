import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
const { PGlite } = await import(process.env.PGLITE_MODULE ?? '@electric-sql/pglite');
const db = new PGlite();
const read = path => readFile(new URL('../' + path, import.meta.url), 'utf8');
const migration = await read('migrations/20261225211000_ranking_chart_windows.sql');
for (const series of ['unique_user', 'modality_usage', 'market_share']) {
  for (const suffix of ['', '_json']) {
    const sql = await read(`schemas/public/functions/get_public_${series}_timeseries${suffix}.sql`);
    assert.ok(migration.includes(sql.split('\nGRANT EXECUTE ON FUNCTION "public"')[0].trim()), series + suffix);
  }
}

await db.exec(`
  begin;
  set timezone = 'UTC';
  create role anon; create role authenticated; create role service_role;
  create schema private;
  create table private.v2_rpc_models_compat(model_id text, organisation_id text);
  create table private.v2_rpc_labs_compat(organisation_id text, colour text);
  create function public.public_decision_only_models() returns table(model_slug text) language sql as 'select null::text where false';
  create table reporting_model_user_usage_daily(day_bucket date, model_id text, actor_hash text, requests bigint, tokens bigint);
  insert into reporting_model_user_usage_daily select current_date-i,'model','a',1,1 from generate_series(-1,365) i;
  create table v2_models(model_slug text, lab_slug text, hidden boolean, status text);
  create table v2_labs(lab_slug text, colour text, name text, metadata jsonb);
  create table v2_providers(provider_slug text, metadata jsonb);
  insert into v2_models values ('model','lab',false,'active');
  create table v2_model_provider_routes(provider_model_id text, provider_slug text, is_stealth boolean,
    routing_enabled boolean, status text, effective_from timestamptz, effective_to timestamptz);
  insert into v2_model_provider_routes values ('r','provider',false,true,'active');
  create table reporting_usage_daily(usage_date date, rollup_id int, model_slug text, provider_model_id text,
    requests bigint, app_id text, successful_requests bigint, cost_nanos bigint, latency_sum_ms int,
    latency_count int, throughput_sum int, throughput_count int, generation_sum_ms int, generation_count int);
  create table reporting_usage_hourly(bucket_start timestamptz, like reporting_usage_daily);
  create table v2_public_usage_daily_meters(rollup_id int, meter_key text, quantity numeric);
  create table v2_public_usage_hourly_meters(like v2_public_usage_daily_meters);
  insert into reporting_usage_daily select current_date-i,i,'model','r',1 from generate_series(-1,365) i;
  insert into reporting_usage_hourly(bucket_start,rollup_id,model_slug,provider_model_id,requests)
    select date_trunc('hour',now())-i*interval '1 hour',i,'model','r',1 from generate_series(-1,168) i;
  create table v2_rpc_gateway_model_usage_daily (
    day_bucket date, model_id text, requests bigint, image_outputs bigint,
    input_text_tokens bigint, output_text_tokens bigint, decision_tokens bigint, image_inputs bigint,
    input_audio_tokens bigint, output_audio_tokens bigint, audio_seconds numeric, speech_seconds numeric,
    transcription_seconds numeric, input_video_tokens bigint, output_video_tokens bigint, video_seconds numeric,
    cached_read_tokens bigint, cached_write_tokens bigint, embedding_tokens bigint, rerank_quad_tokens bigint
  );
  insert into v2_rpc_gateway_model_usage_daily
    select current_date-i,'m'||j,1,1 from generate_series(-1,365) i cross join generate_series(1,21) j;
  ${migration}
  set timezone = 'America/Los_Angeles';
`);
const scalar = async sql => (await db.query('select ' + sql + ' as result limit 1000')).rows[0].result;
const today = await scalar("date_trunc('day',now(),'UTC')");
for (const [range, days] of Object.entries({ today: 1, week: 7, '4w': 28, month: 30, year: 365 })) {
  for (const rpc of [`unique_user_timeseries_json('${range}','day',10)`, `market_share_timeseries_json('provider','${range}','day',8)`]) {
    const rows = await scalar('get_public_' + rpc);
    assert.equal(rows.length, days);
    assert.equal(Date.parse(rows.at(-1).bucket), today.getTime());
  }
  const chart = await scalar(`get_public_modality_usage_timeseries_json('image_outputs','${range}',20)`);
  assert.equal(chart.reduce((sum, row) => sum + row.tokens, 0), days * 21);
  if (range === 'year') {
    assert.ok(chart.length > 1000);
    assert.equal(Date.parse(chart.at(-1).bucket), (await scalar("date_trunc('week',now(),'UTC')")).getTime());
  }
}
for (const [range, bucket, hours] of [['week','hour',168], ['24h','day',24]]) {
  const rows = await scalar(`get_public_market_share_timeseries_json('organization','${range}','${bucket}',8)`);
  assert.equal(rows.reduce((sum, row) => sum + row.requests, 0), hours);
}
await db.exec('rollback');
await db.close();
