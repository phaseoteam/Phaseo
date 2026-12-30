// Run with node supabase/tests/public-read-load.test.mjs. No live credentials.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
const { PGlite } = await import(process.env.PGLITE_MODULE ?? '@electric-sql/pglite');

const db = new PGlite();
const migration = await readFile(new URL('../migrations/20261230094500_reduce_public_read_load.sql', import.meta.url), 'utf8');
const scalar = async sql => (await db.query('select ' + sql + ' as value')).rows[0].value;
try {
  await db.exec(`
    create role anon; create role authenticated; create role service_role bypassrls;
    create schema private;
    grant usage on schema private to service_role;
    create table public.v2_models(model_slug text primary key, hidden boolean, status text, released_at timestamptz, license text);
    insert into public.v2_models values ('lab/a',false,'active',now(),'MIT'),('lab/b',true,'active',now(),null);
    create table public.v2_model_aliases(alias_slug text, model_slug text, enabled boolean);
    insert into public.v2_model_aliases values ('latest','lab/a',true),('lab/a','lab/b',false);
    create table public.v2_model_provider_routes(provider_model_id text, is_stealth boolean, metadata jsonb, effective_from timestamptz, effective_to timestamptz);
    insert into public.v2_model_provider_routes values ('route',true,'{"external_routing_override":true}',now(),null);
    create table public.v2_benchmark_results(effective_to timestamptz);
    create table public.provider_catalog_sources(last_success_at timestamptz);
    create table public.artificial_analysis_public_snapshots(snapshot_id uuid primary key,major_version int, methodology_version text,fetched_at timestamptz,payload jsonb);
    insert into public.artificial_analysis_public_snapshots values (gen_random_uuid(),1,'1.0',now(),
      '{"models":[{"id":"a","sourceData":{"private":true}}],"matching":{"sources":[{"id":"a","model_id":"lab/a"}]}}');
    create table public.revisions(revision int);
    insert into public.revisions values (1);
    create function public.gateway_catalogue_revision() returns text language sql as $$select revision::text from public.revisions$$;
    create table public.v2_providers(provider_slug text, status text);
    insert into public.v2_providers values ('provider','active');
    create function public.get_v2_provider_region_map(text[]) returns table(provider_slug text,regions text[])
      language sql as $$select 'provider', array['eu']$$;
    create sequence builds;
    create function public.get_monitor_model_rows(boolean) returns table(model_id text,provider_id text,provider_api_model_id text,capability_id text,capability_status text, build bigint)
      language sql as $$select 'lab/a','provider','route','text','active',nextval('public.builds')$$;
    create function public.get_benchmark_directory() returns table(benchmark_id text, model_count bigint) language sql as $$ select 'b', 1::bigint union all select 'a', 2::bigint $$;
    grant select on all tables in schema public to service_role;
  `);
  for (const name of ['pricing_skus','subscription_plans','subscription_plan_offers','subscription_offer_prices','subscription_plan_allowances','subscription_plan_features','subscription_plan_models']) {
    await db.exec(`create table public.v2_${name}(effective_from timestamptz, effective_to timestamptz)`);
  }
  await db.exec(migration);
  for (const role of ['anon','authenticated']) {
    await db.exec('set role ' + role);
    for (const name of ['resolve_visible_model','get_public_read_revision','get_public_read_snapshot']) {
      await assert.rejects(scalar(`public.${name}('monitor')`), /permission denied/);
    }
    await db.exec('reset role');
  }
  await db.exec('set role service_role');
  assert.equal(await scalar("public.resolve_visible_model('LATEST')"), 'lab/a');
  assert.equal(await scalar("public.resolve_visible_model('lab/b')"), null);
  const aa = await scalar('public.get_artificial_analysis_public_models()');
  assert.deepEqual(aa.models,[{id:'a',model_id:'lab/a'}]);
  const monitor = () => scalar("public.get_public_read_snapshot('monitor')");
  const rows = await monitor();
  assert.equal(rows[0].is_stealth,true);
  assert.deepEqual(rows[0].execution_regions,['eu']);
  assert.equal(rows[0].external_routing_override,true);
  assert.deepEqual(await monitor(),rows);
  assert.deepEqual(await scalar("public.get_public_read_snapshot('benchmarks')"),[{benchmark_id:'a',model_count:2},{benchmark_id:'b',model_count:1}]);
  await assert.rejects(scalar("public.get_public_read_snapshot('other')"),/unknown snapshot/);
  const revision = () => scalar("public.get_public_read_revision('subscriptions')");
  const before = await revision();
  await db.exec("reset role; insert into public.v2_subscription_plans values(now(),null)");
  assert.notEqual(before,await revision());
  await db.exec("update public.revisions set revision=2; update public.v2_models set hidden=true");
  assert.equal(await scalar("public.resolve_visible_model('latest')"),null);
  assert.equal((await scalar('public.get_artificial_analysis_public_models()')).total,0);
  assert.equal((await monitor())[0].build,2);
  await db.exec("delete from public.artificial_analysis_public_snapshots");
  assert.equal(await scalar('(select count(*) from private.aa_public_models)'),0);
  // Simulate a catalogue revision advancing inside a cold directory build.
  await db.exec(`
    create or replace function public.get_benchmark_directory()
    returns table(benchmark_id text, model_count bigint) language sql volatile as $$
      update public.revisions set revision = revision + 1;
      select 'changed', 3::bigint
    $$;
  `);
  const stored = () => scalar("(select payload from private.public_read_snapshots where kind = 'benchmarks')");
  const previous = await stored();
  assert.deepEqual(await scalar("public.get_public_read_snapshot('benchmarks')"), [{benchmark_id:'changed',model_count:3}]);
  assert.deepEqual(await stored(), previous);

  // A scheduled price change invalidates a read even without another write.
  await db.exec("begin; insert into public.v2_pricing_skus values (now() + interval '1 millisecond',null)");
  const priceVersion = () => scalar("public.get_public_read_revision('pricing')");
  const pending = await priceVersion();
  await db.exec("select pg_sleep(0.005); commit");
  assert.notEqual(await priceVersion(),pending);

  // Exercise the actual boundary expression with production-sized inputs.
  for (const table of ['v2_pricing_skus', 'v2_model_provider_routes']) {
    await db.exec(`insert into public.${table}(effective_from, effective_to)
      select now() - i * interval '1 minute', now() - i * interval '1 second'
      from generate_series(1,15000) i; analyze public.${table};`);
  }
  const probe = migration.match(/boundary := (greatest\(\s+\(SELECT max\(effective_from\)[^;]+);/)[1];
  const plan = (await db.query('explain (analyze, timing off) select ' + probe)).rows.map(row => row['QUERY PLAN']).join('\n');
  for (const table of ['v2_pricing_skus', 'v2_model_provider_routes']) {
    for (const col of ['effective_from', 'effective_to']) assert.ok(plan.includes(table + '_' + col + '_idx'), plan);
  }
  console.log(plan.split('\n').filter(line => line.includes('Index') || line.includes('Execution Time')).join('\n'));
  console.log('Public read snapshot, revision, permissions and projection contracts passed');
} finally {
  await db.close();
}
