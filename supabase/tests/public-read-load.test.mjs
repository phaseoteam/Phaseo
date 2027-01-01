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
  // Apply the scoped migration on top of the previous API, retaining snapshot callers.
  await db.exec(`
    truncate v2_model_provider_routes, v2_pricing_skus;
    alter table v2_model_provider_routes add column model_slug text;
    alter table v2_pricing_skus add column provider_model_id text, add column sku_id uuid primary key;
    create table v2_pricing_sku_meters(sku_id uuid, price_nanos bigint);
    create table public_monitor_weekly_usage(id int);
    create table private.routing_catalogue_revision(singleton boolean primary key, revision bigint);
    insert into private.routing_catalogue_revision values(true, 1);
  `);
  for (const name of ['v2_labs','v2_benchmark_sources','v2_benchmarks','v2_route_capabilities',
    'v2_route_variants','v2_provider_regions','v2_service_tiers','provider_rate_limits',
    'provider_catalog_policy_approvals','v2_subscription_plan_model_usage']) {
    await db.exec(`create table public.${name}(provider_model_id text, updated_at timestamptz)`);
  }
  await db.exec(await readFile(new URL('../migrations/20261230120000_scope_public_read_revisions.sql', import.meta.url), 'utf8'));
  const revisions = () => scalar(`array[
    get_public_read_revision('pricing','lab/a'),get_public_read_revision('pricing','lab/b'),
    get_public_read_revision('pricing'),get_public_read_revision('monitor'),
    get_public_read_revision('subscriptions'),get_public_read_revision('benchmarks')]`);
  async function changes(sql, expected) {
    const old = await revisions();
    await db.exec(sql);
    const current = await revisions();
    assert.deepEqual(current.flatMap((value,i) => value === old[i] ? [] : [i]),expected,sql);
  }
  // Check lock order before any counter write, including subscription-only changes.
  await db.exec(`
    create function require_routing_lock() returns trigger language plpgsql as $lock$
    begin
      if not exists (select from pg_locks where pid = pg_backend_pid()
        and relation = 'private.routing_catalogue_revision'::regclass and mode = 'RowShareLock' and granted)
      then raise exception 'website counter written before routing lock'; end if;
      return new;
    end $lock$;
    create trigger check_lock before insert or update on private.website_revisions
      for each row execute function require_routing_lock();
  `);
  await changes("insert into v2_benchmarks values ('bench',now())",[5]);
  await changes("update v2_benchmarks set updated_at=clock_timestamp()",[]);
  await changes("insert into v2_benchmarks select i::text,now() from generate_series(1,1000) i",[5]);
  assert.equal(await scalar("(select revision::int from private.website_revisions where domain='benchmarks')"),2);
  await changes("update v2_providers set status='disabled' where false",[]);
  await changes("update v2_providers set status=status",[]);
  await changes("insert into v2_subscription_plan_features values(now(),null)",[4]);
  await changes("insert into v2_model_provider_routes(provider_model_id,model_slug,effective_from) values('r','lab/a',now())",[0,2,3]);
  await changes("update v2_model_provider_routes set is_stealth=true",[0,2,3,5]);
  await changes("insert into v2_pricing_skus values(now(),null,'r','00000000-0000-0000-0000-000000000001')",[0,2,3]);
  await changes("insert into v2_pricing_sku_meters select sku_id,100 from v2_pricing_skus",[0,2,3]);
  await changes("update v2_model_provider_routes set model_slug='lab/b'",[0,1,2,3,5]);
  await changes("delete from v2_pricing_sku_meters",[1,2,3]);
  await changes("truncate v2_route_variants",[0,1,2,3]);
  await changes("begin; update v2_providers set status='disabled'; rollback",[]);
  await changes("update v2_providers set status='disabled'",[0,1,2,3]);
  await db.exec("begin; update v2_pricing_skus set effective_to=now()+interval '2 milliseconds'");
  await changes("select pg_sleep(0.006); commit",[1,2,3]);
  for (const role of ['anon','authenticated','service_role']) {
    await db.exec('set role ' + role);
    await assert.rejects(db.exec("delete from private.website_revisions"), /permission denied/);
    if (role === 'service_role') await revisions();
    else await assert.rejects(revisions(), /permission denied/);
    await db.exec('reset role');
  }
  await db.exec(`
    drop function public.get_monitor_model_rows(boolean);
    insert into v2_providers values ('other','external');
    insert into v2_model_provider_routes(provider_model_id,model_slug,is_stealth,metadata) values
      ('normal','lab/a',false,'{}'),('override','lab/a',false,'{"external_routing_override":true}'),
      ('secret','lab/a',true,'{}'),('excluded','lab/a',false,'{}');
    create function public.get_monitor_model_rows(boolean)
    returns table(model_id text,provider_id text,provider_api_model_id text,capability_id text,capability_status text,capability_params jsonb)
    language sql as $mock$
      select case when id='excluded' then 'lab/a' else 'lab/a:free' end,
        case when id='normal' then 'provider' else 'other' end, id, 'text',
        case when id='internal' then 'internal_testing' else 'active' end,
        '{"properties":{"temperature":null,"tools":{},"thinking":{},"web\\nsearch":{}}}'::jsonb
          || jsonb_build_object('description',repeat('fixture ',128) || chr(10) || 'structured' || chr(9) || 'outputs')
      from unnest(array['normal','override','secret','excluded','internal']) id
    $mock$;
  `);
  await db.exec(await readFile(new URL('../migrations/20261230154000_compact_monitor_snapshot.sql', import.meta.url), 'utf8'));
  await db.exec("set role service_role");
  const compact = await scalar("public.get_public_read_snapshot('monitor_compact')");
  assert.deepEqual(compact.map(row => row.provider_api_model_id), ['normal','override','secret']);
  assert.equal(compact[2].is_stealth, true);
  assert.equal(compact[0].model_license, 'MIT');
  assert.equal('capability_params' in compact[0], false);
  assert.deepEqual(compact[0].features, ['reasoning','structured_outputs','tools','web_search']);
  assert.ok(compact[0].supported_parameters.includes('temperature'));
  assert.deepEqual(await scalar("public.get_public_read_snapshot('monitor_compact')"),compact);
  const legacy = await monitor();
  assert.equal(legacy.length,4);
  assert.ok(JSON.stringify(compact).length < JSON.stringify(legacy).length / 2);
  await db.exec("reset role; update v2_providers set status='active' where provider_slug='other'");
  assert.equal((await scalar("public.get_public_read_snapshot('monitor_compact')")).length,4);
  await db.exec("set role anon");
  await assert.rejects(scalar("public.get_public_read_snapshot('monitor_compact')"), /permission denied/);
  console.log('Public read snapshot, revision, permissions and projection contracts passed');
} finally {
  await db.close();
}
