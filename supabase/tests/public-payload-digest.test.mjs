// Content digests for web-api's shared public payloads (public.get_public_payload_digest).
// Run: node supabase/tests/public-payload-digest.test.mjs
// (set PGLITE_MODULE to a pglite dist/index.js file URL when it is not installed here).
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const { PGlite } = await import(process.env.PGLITE_MODULE ?? '@electric-sql/pglite');

const migration = await readFile(new URL('../migrations/20261209115752_public_payload_digest.sql', import.meta.url), 'utf8');
const schema = (path) => readFile(new URL(`../schemas/${path}`, import.meta.url), 'utf8').then((text) => text.replace(/\r\n/g, '\n').trimEnd());

// The migration carries the declarative definition verbatim, and the manifest lists it.
const path = 'public/functions/get_public_payload_digest.sql';
assert.ok(migration.replace(/\r\n/g, '\n').includes(await schema(path)), `migration includes ${path}`);
const manifest = JSON.parse(await readFile(new URL('../schemas/.pgdelta-export.json', import.meta.url), 'utf8'));
for (const list of ['loadOrder', 'files']) assert.ok(manifest[list].includes(path), `manifest ${list} lists ${path}`);
assert.doesNotMatch(migration.replace(/\$function\$[\s\S]*?\$function\$/g, ''), /\b(DROP|TRUNCATE|DELETE FROM)\b/i);

const db = new PGlite();
const digest = async (kind, args = {}) => (await db.query('select public.get_public_payload_digest($1, $2::jsonb) as d', [kind, JSON.stringify(args)])).rows[0].d;

try {
  // Minimal stand-ins for the catalogue tables and read functions the digests cover.
  await db.exec(`
    create role anon; create role authenticated; create role service_role;
    create table public.pricing_rows (model_slug text, payload jsonb);
    create function public.get_v2_model_pricing(p_model_slug text, p_region text, p_service_tier text, p_include_external boolean default false)
      returns setof jsonb language sql stable as $$
        select payload from public.pricing_rows where model_slug = p_model_slug
          and (p_include_external or coalesce((payload ->> 'external')::boolean, false) = false) $$;
    create table public.plan_rows (model_slug text, payload jsonb);
    create function public.get_v2_subscription_catalogue(p_plan_id text, p_model_slug text, p_include_hidden boolean default false)
      returns setof jsonb language sql stable as $$ select payload from public.plan_rows where model_slug = p_model_slug $$;
    create table public.usage_rows (model_slug text, plan_id text, monthly_tokens numeric);
    create function public.get_v2_subscription_model_usage(p_model_slug text, p_plan_id text)
      returns table(model_slug text, plan_id text, monthly_tokens numeric) language sql stable as $$
        select u.model_slug, u.plan_id, u.monthly_tokens from public.usage_rows u where u.model_slug = p_model_slug $$;
    create function public.get_v2_model_benchmarks(p_model_slug text) returns table(benchmark_id text, score text)
      language sql stable as $$ select 'mmlu', '90' where p_model_slug = 'a/one' $$;
    create function public.get_model_benchmark_profile(p_model_slug text) returns table(benchmark_id text, model_rank bigint)
      language sql stable as $$ select 'mmlu', 3::bigint where p_model_slug = 'a/one' $$;
    create table public.v2_model_provider_routes (provider_model_id text primary key, model_slug text, provider_slug text, status text);
    create table public.v2_pricing_skus (sku_id text primary key, provider_model_id text, status text);
    create table public.v2_pricing_sku_meters (sku_id text, meter_key text, price_nanos numeric, billable boolean);
    create table public.v2_route_capabilities (provider_model_id text, capability_id text, status text);
    create view public.v2_effective_route_capabilities as select * from public.v2_route_capabilities;
    create table public.v2_providers (provider_slug text primary key, name text);

    insert into public.pricing_rows values
      ('a/one', '{"id":"sku-1","price":1}'), ('a/one', '{"id":"sku-2","price":2}'), ('a/one', '{"id":"sku-x","external":true}');
    insert into public.plan_rows values ('a/one', '{"plan":"pro","price":20}');
    insert into public.usage_rows values ('a/one', 'pro', 1000);
    insert into public.v2_providers values ('p1', 'Provider One'), ('p2', 'Provider Two');
    insert into public.v2_model_provider_routes values
      ('p1:a/one', 'a/one', 'p1', 'active'), ('p1:a/one-fast', 'a/one-fast', 'p1', 'active'), ('p2:b/two', 'b/two', 'p2', 'active');
    insert into public.v2_pricing_skus values ('s1', 'p1:a/one', 'active'), ('s2', 'p1:a/one-fast', 'active'), ('s3', 'p2:b/two', 'active');
    insert into public.v2_pricing_sku_meters values ('s1', 'input', 100, true), ('s1', 'internal', 1, false), ('s2', 'input', 200, true), ('s3', 'input', 300, true);
    insert into public.v2_route_capabilities values ('p1:a/one', 'text.generate', 'active'), ('p2:b/two', 'text.generate', 'active');
  `);
  await db.exec(migration);

  // model_pricing: a hex md5 that follows the content, not the row order, and honours the arguments.
  const pricing = await digest('model_pricing', { model_slug: 'a/one' });
  assert.match(pricing, /^[0-9a-f]{32}$/);
  assert.equal(await digest('model_pricing', { model_slug: 'a/one' }), pricing, 'stable');
  await db.exec(`delete from public.pricing_rows where payload ->> 'id' = 'sku-1'; insert into public.pricing_rows values ('a/one', '{"id":"sku-1","price":1}');`);
  assert.equal(await digest('model_pricing', { model_slug: 'a/one' }), pricing, 'row order does not matter');
  assert.notEqual(await digest('model_pricing', { model_slug: 'a/one', include_external: true }), pricing, 'external listings are a different payload');
  await db.exec(`update public.pricing_rows set payload = '{"id":"sku-2","price":3}' where payload ->> 'id' = 'sku-2';`);
  assert.notEqual(await digest('model_pricing', { model_slug: 'a/one' }), pricing, 'a price change changes the digest');
  assert.notEqual(await digest('model_pricing', { model_slug: 'b/two' }), pricing, 'per model');

  // subscription_catalogue covers both the plans and their measured usage.
  const plans = await digest('subscription_catalogue', { model_slug: 'a/one' });
  await db.exec(`update public.usage_rows set monthly_tokens = 2000;`);
  const plansAfterUsage = await digest('subscription_catalogue', { model_slug: 'a/one' });
  assert.notEqual(plansAfterUsage, plans, 'usage changes count');
  await db.exec(`update public.plan_rows set payload = '{"plan":"pro","price":25}';`);
  assert.notEqual(await digest('subscription_catalogue', { model_slug: 'a/one' }), plansAfterUsage, 'plan changes count');

  // Benchmark reads.
  assert.notEqual(await digest('model_benchmarks', { model_slug: 'a/one' }), await digest('model_benchmarks', { model_slug: 'b/two' }));
  assert.match(await digest('model_benchmark_profile', { model_slug: 'a/one' }), /^[0-9a-f]{32}$/);

  // model_pricing_sources: routes, SKUs, billable meters, capabilities and providers of the listed models only.
  const slugs = { model_slugs: ['a/one', 'a/one-fast', 'a/one-flex'] };
  const sources = await digest('model_pricing_sources', slugs);
  await db.exec(`update public.v2_pricing_sku_meters set price_nanos = 301 where sku_id = 's3';
    update public.v2_providers set name = 'Provider Two!' where provider_slug = 'p2';`);
  assert.equal(await digest('model_pricing_sources', slugs), sources, 'other models do not count');
  await db.exec(`update public.v2_pricing_sku_meters set price_nanos = 2 where sku_id = 's1' and not billable;`);
  assert.equal(await digest('model_pricing_sources', slugs), sources, 'non-billable meters do not count');
  for (const [label, change] of [
    ['a meter price', `update public.v2_pricing_sku_meters set price_nanos = 201 where sku_id = 's2'`],
    ['a SKU status', `update public.v2_pricing_skus set status = 'deprecated' where sku_id = 's1'`],
    ['a capability', `update public.v2_route_capabilities set status = 'disabled' where provider_model_id = 'p1:a/one'`],
    ['a provider', `update public.v2_providers set name = 'Provider 1' where provider_slug = 'p1'`],
    ['a new variant route', `insert into public.v2_model_provider_routes values ('p2:a/one-flex', 'a/one-flex', 'p2', 'active')`],
  ]) {
    const before = await digest('model_pricing_sources', slugs);
    await db.exec(change);
    assert.notEqual(await digest('model_pricing_sources', slugs), before, `${label} changes the digest`);
  }

  // Unknown kinds are rejected; only the service role may call it.
  await assert.rejects(() => digest('everything'), /unknown_payload_digest_kind/);
  const grants = (await db.query(`select grantee from information_schema.routine_privileges
    where routine_schema = 'public' and routine_name = 'get_public_payload_digest' order by grantee`)).rows.map((row) => row.grantee);
  assert.ok(grants.includes('service_role'), 'service role may call it');
  for (const role of ['anon', 'authenticated', 'PUBLIC']) assert.ok(!grants.includes(role), `${role} may not call it`);

  console.log('public-payload-digest: ok');
} finally {
  await db.close();
}
