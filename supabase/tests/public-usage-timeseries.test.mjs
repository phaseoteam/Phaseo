// Run with PGLITE_MODULE pointing to @electric-sql/pglite/dist/index.js.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
const { PGlite } = await import(process.env.PGLITE_MODULE ?? '@electric-sql/pglite');
const db = new PGlite();
await db.exec(`
  create role anon; create role authenticated; create role service_role;
  create schema private;
  create table private.v2_rpc_models_compat(model_id text, organisation_id text);
  create table private.v2_rpc_labs_compat(organisation_id text, colour text);
  create table v2_rpc_gateway_model_usage_daily(day_bucket date, model_id text, requests bigint, total_tokens bigint);
  create table v2_web_public_usage_hourly(bucket_15m timestamptz, canonical_model_id text, requests bigint, total_tokens numeric);
  begin;
  set timezone = 'UTC';
  insert into v2_rpc_gateway_model_usage_daily
    select current_date - i, 'daily', 1, 100 from generate_series(-1,365) i;
  insert into v2_web_public_usage_hourly
    select date_trunc('hour', now()) - i * interval '1 hour', 'hourly', 1, 10
    from generate_series(-1,168) i;
`);
await db.exec(await readFile(new URL('../migrations/20261225172001_public_usage_timeseries.sql', import.meta.url), 'utf8'));
const series = async (period, bucket) => (await db.query(
  'select get_public_usage_timeseries_json($1, $2, 10) as result', [period, bucket])).rows[0].result;
const todayHours = (await db.query("select extract(hour from now())::int + 1 as n")).rows[0].n;
for (const [period, days] of Object.entries({ today: 1, '24h': 1, week: 7, '4w': 28, month: 30, year: 365, all: null })) {
  for (const bucket of ['15m', 'hour', 'day', 'week', 'month']) {
    if (!days || bucket === '15m' || (bucket === 'hour' && days > 7)) {
      await db.exec('savepoint invalid');
      await assert.rejects(series(period, bucket), { code: '22023' });
      await db.exec('rollback to invalid; release invalid');
      continue;
    }
    const rows = await series(period, bucket);
    const hourly = bucket === 'hour' || period === '24h';
    const count = hourly ? (period === 'today' ? todayHours : days * 24) : days;
    assert.equal(rows.reduce((sum, row) => sum + row.tokens, 0), count * (hourly ? 10 : 100));
    if (bucket === 'hour') assert.equal(rows.length, count);
    for (const row of rows) {
      const date = new Date(row.bucket);
      assert.ok(date <= new Date());
      if (bucket !== 'hour') assert.equal(date.getUTCHours(), 0);
      if (bucket === 'week') assert.equal(date.getUTCDay(), 1);
      if (bucket === 'month') assert.equal(date.getUTCDate(), 1);
    }
    await db.exec("set timezone = 'Asia/Kathmandu'");
    assert.deepEqual(await series(period, bucket), rows);
    await db.exec("set timezone = 'UTC'");
  }
}
await db.exec(`
  insert into v2_web_public_usage_hourly
    select bucket_15m, 'model-' || i, 1, 1 from v2_web_public_usage_hourly cross join generate_series(1,12) i;
`);
const dense = await series('week', 'hour');
assert.equal(dense.length, 168 * 11);
assert.equal(dense.filter(row => row.model_id === 'Other' && row.tokens === 3).length, 168);
await db.exec('rollback');
await db.close();
