// Run with PGLITE_MODULE pointing to an externally installed PGlite module.
// get_v2_model_pricing leaves external providers out by default. Model pages
// ask for them with p_include_external, and they must come back marked as
// external and never as active gateway routes.
import assert from 'node:assert/strict';
import { readdir, readFile } from 'node:fs/promises';
const { PGlite } = await import(process.env.PGLITE_MODULE ?? '@electric-sql/pglite');

const read = (path) => readFile(new URL(path, import.meta.url), 'utf8');
const rawSchema = await read('../schemas/public/functions/get_v2_model_pricing_without_stealth_redaction.sql');
const wrapperSchema = await read('../schemas/public/functions/get_v2_model_pricing.sql');
const migrationNames = await readdir(new URL('../migrations/', import.meta.url));
const readMigration = async (suffix) => {
  const name = migrationNames.find((candidate) => candidate.endsWith(suffix));
  assert.ok(name, `forward migration ${suffix} exists`);
  return read(`../migrations/${name}`);
};
const migration = await readMigration('_list_external_providers_on_model_pages.sql');
const retentionMigration = await readMigration('_provider_retention_in_pricing.sql');
const routeRegionsMigration = await readMigration('_add_route_regions_to_model_pricing.sql');
const stealthRedactionMigration = await readMigration('_redact_stealth_pricing_rule_regions.sql');
// The generator reformats signatures, so compare function bodies only.
const bodies = (sql) => sql.split('$function$').filter((_, index) => index % 2 === 1).map((text) => text.trim());
assert.ok(bodies(routeRegionsMigration).includes(bodies(rawSchema)[0]), 'declarative definition matches the latest raw migration');
assert.ok(bodies(stealthRedactionMigration).includes(bodies(wrapperSchema)[0]), 'declarative definition matches the latest wrapper migration');

const db = new PGlite();
await db.exec(`
create role service_role; create role anon; create role authenticated;
create table v2_route_variants(variant_id uuid,provider_model_id text,service_tier_slug text,variant_key text,execution_region text,data_region text,endpoint_label text,status text,routing_enabled boolean,metadata jsonb);
create table v2_model_provider_routes(provider_slug text,provider_model_id text,model_slug text,provider_model_slug text,status text,routing_enabled boolean,provider_availability_status text,phaseo_status text,access_scope text,input_modalities text[],output_modalities text[],context_length integer,max_output_tokens integer,effective_from timestamptz,effective_to timestamptz,metadata jsonb,is_stealth boolean default false);
create table v2_providers(provider_slug text,name text,status text,routing_enabled boolean,provider_family_slug text,offer_label text,offer_scope text,country_code text,metadata jsonb,base_url text,residency_mode text,default_execution_regions text[],default_data_regions text[],zero_data_retention boolean,prompt_training_policy text,data_policy_tier text,data_policy_confidence text,data_policy_contract_mode text,data_retention_days integer);
create table v2_route_capabilities(provider_model_id text,capability_id text,status text,params jsonb,metadata jsonb,max_input_tokens integer,max_output_tokens integer);
create table v2_pricing_skus(sku_id uuid,provider_model_id text,route_variant_id uuid,operation text,service_tier_slug text,currency text,status text,effective_from timestamptz,effective_to timestamptz,metadata jsonb,description text);
create table v2_pricing_sku_meters(sku_id uuid,sku_meter_id uuid,meter_key text,modality text,direction text,display_label text,display_unit text,unit text,unit_quantity numeric,price_nanos numeric,meter_order integer,billable boolean,metadata jsonb);
create function resolve_catalog_data_policy(text, text) returns jsonb language sql as $$ select '{}'::jsonb $$;
-- Production has the three-argument versions that the migration replaces.
create function get_v2_model_pricing(text, text, text) returns setof jsonb language sql as $$ select null::jsonb $$;
create function get_v2_model_pricing_without_stealth_redaction(text, text, text) returns setof jsonb language sql as $$ select null::jsonb $$;

-- A first-party provider, an external catalogue listing (provider routing on,
-- route fully enabled, like OpenRouter today) and an external route that opts
-- into routing with the override.
insert into v2_providers(provider_slug,name,status,routing_enabled,metadata,data_retention_days) values
  ('first','First','active',true,'{"data_retention_status":"stated","data_retention_notes":"Abuse monitoring","data_retention_source_url":"https://example.com/retention"}',30);
insert into v2_providers(provider_slug,name,status,routing_enabled,metadata) values
  ('listing','Listing','external',true,'{}'),
  ('override','Override','external',true,'{}');
insert into v2_model_provider_routes(provider_slug,provider_model_id,model_slug,provider_model_slug,status,routing_enabled,provider_availability_status,phaseo_status,access_scope,metadata) values
  ('first','first:m','m','m','active',true,'available','enabled','public','{}'),
  ('listing','listing:m','m','m','active',true,'available','enabled','public','{}'),
  ('override','override:m','m','m','active',true,'available','enabled','public','{"external_routing_override":"true"}');
insert into v2_route_variants(provider_model_id,service_tier_slug,status,routing_enabled,metadata)
  select id,'standard','active',true,'{}' from unnest(array['first:m','listing:m','override:m']) id;
insert into v2_route_capabilities(provider_model_id,capability_id,status,params) select id,'text.generate','active','{}' from unnest(array['first:m','listing:m','override:m']) id;
insert into v2_pricing_skus(sku_id,provider_model_id,operation,service_tier_slug,currency,status,effective_from,metadata)
  select md5(id)::uuid,id,'text.generate','standard','USD','active',now()-interval '1 day','{}' from unnest(array['first:m','listing:m','override:m']) id;
insert into v2_pricing_sku_meters(sku_id,meter_key,unit,unit_quantity,price_nanos,billable,meter_order,metadata)
  select sku_id,'input_text_tokens','token',1000000,2000000000,true,1,'{}' from v2_pricing_skus;
`);
await db.exec(migration);
await db.exec(retentionMigration);
await db.exec(routeRegionsMigration);
await db.exec(stealthRedactionMigration);

const pricing = async (sql) => Object.fromEntries(
  (await db.query(sql)).rows.map((row) => row.get_v2_model_pricing).map((row) => [row.provider.api_provider_id, row]),
);

const byDefault = await pricing("select * from get_v2_model_pricing('m')");
assert.deepEqual(Object.keys(byDefault).sort(), ['first', 'override'], 'external listings stay out unless asked for');

const withExternal = await pricing("select * from get_v2_model_pricing('m', null, null, true)");
assert.deepEqual(Object.keys(withExternal).sort(), ['first', 'listing', 'override'], 'external listings are returned on request');
assert.equal(withExternal.listing.provider.status, 'external', 'listing is marked external');
assert.equal(withExternal.listing.pricing_rules.length, 1, 'listing keeps its price');
assert.equal(withExternal.listing.pricing_rules[0].price_per_unit, 2, 'listing price is read from its SKU');
assert.ok(withExternal.listing.provider_models.every((row) => row.is_active_gateway === false), 'external listing is never an active gateway route');
assert.ok(withExternal.override.provider_models.every((row) => row.is_active_gateway === true), 'overridden external route stays routable');
assert.ok(withExternal.first.provider_models.every((row) => row.is_active_gateway === true), 'first-party route stays routable');
assert.equal(withExternal.first.provider.data_retention_days, 30, 'provider retention days are returned');
assert.equal(withExternal.first.provider.data_retention_status, 'stated', 'provider retention status is returned');
assert.equal(withExternal.first.provider.data_retention_notes, 'Abuse monitoring', 'provider retention notes are returned');
assert.equal(withExternal.first.provider.data_retention_source_url, 'https://example.com/retention', 'provider retention source is returned');
assert.equal(withExternal.listing.provider.data_retention_days, null, 'unknown retention stays unknown');
assert.equal(withExternal.listing.provider.data_retention_status, null, 'missing retention status stays null');

await db.close();
console.log('External provider pricing listing passed');
