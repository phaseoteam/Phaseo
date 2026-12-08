import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
const { PGlite } = await import(process.env.PGLITE_MODULE ?? '@electric-sql/pglite');

const db = new PGlite();
const teeRoute = '30000000-0000-4000-8000-000000000011';
const plainRoute = '30000000-0000-4000-8000-000000000012';
const one = async (sql, params = []) => (await db.query(sql, params)).rows[0].value;
const read = (path) => readFile(new URL(path, import.meta.url), 'utf8');

try {
  const migration = await read('../migrations/20261208123700_provider_trusted_execution.sql');
  const tableSchema = await read('../schemas/public/tables/v2_providers.sql');
  const functionSchema = await read('../schemas/public/functions/gateway_fetch_public_catalog_at.sql');
  // The migration re-creates the function exactly as the declarative schema defines it.
  assert.ok(migration.includes(functionSchema), 'migration carries the declarative gateway_fetch_public_catalog_at');
  assert.match(tableSchema, /"trusted_execution"\s+boolean\s+NOT NULL DEFAULT false/);
  assert.match(migration, /ADD COLUMN "trusted_execution" boolean NOT NULL DEFAULT false/);

  await db.exec(await read('./fixtures/context-bundle-before.sql'));
  await db.exec(await read('../migrations/20260916121303_gateway_context_bundle.sql'));
  // Columns and objects added to the live catalogue after the context-bundle fixture was captured.
  await db.exec(`
    alter table public.v2_providers
      add column if not exists routable boolean, add column if not exists credential_mode text,
      add column if not exists provider_family_slug text, add column if not exists offer_scope text,
      add column if not exists offer_label text, add column if not exists residency_mode text,
      add column if not exists default_execution_regions text[], add column if not exists default_data_regions text[],
      add column if not exists zero_data_retention boolean, add column if not exists prompt_training_policy text,
      add column if not exists data_policy_tier text, add column if not exists data_policy_confidence text,
      add column if not exists data_policy_contract_mode text, add column if not exists data_policy_variant text,
      add column if not exists stream_cancellation_support text, add column if not exists stream_cancellation_stops_provider_billing boolean,
      add column if not exists stream_cancellation_usage_recovery text, add column if not exists stream_cancellation_evidence_kind text,
      add column if not exists stream_cancellation_source_url text;
    alter table public.v2_models add column if not exists retired_at timestamptz;
    alter table public.v2_model_provider_routes add column if not exists credential_mode text;
    alter table public.v2_pricing_skus add column if not exists service_tier_slug text;
    create table if not exists private.routing_catalogue_revision (singleton boolean primary key default true, revision bigint not null);
    insert into private.routing_catalogue_revision(singleton, revision) values (true, 42) on conflict do nothing;
    grant select, update on table private.routing_catalogue_revision to service_role;
    create or replace function public.gateway_catalogue_revision() returns text language sql stable set search_path to ''
      as $$ select revision::text from private.routing_catalogue_revision where singleton $$;
    create or replace function public.resolve_catalog_data_policy(text, text) returns jsonb language sql stable set search_path to ''
      as $$ select null::jsonb $$;
    grant execute on function public.resolve_catalog_data_policy(text, text) to service_role;
  `);
  await db.exec(migration);

  await db.exec(`
    insert into public.v2_models(model_slug,status,hidden,input_modalities,output_modalities) values ('lab/model','active',false,array['text'],array['text']);
    insert into public.v2_providers(provider_slug,status,routing_enabled,metadata) values ('enclave','active',true,'{}'),('plain','active',true,'{}');
    insert into public.v2_model_provider_routes(provider_model_id,provider_slug,model_slug,provider_model_slug,status,routing_enabled,input_modalities,output_modalities,metadata)
      values ('${teeRoute}','enclave','lab/model','e2ee-model','active',true,array['text'],array['text'],'{}'),
             ('${plainRoute}','plain','lab/model','model','active',true,array['text'],array['text'],'{}');
    insert into public.v2_route_capabilities(provider_model_id,capability_id,status,params,created_at) values
      ('${teeRoute}','text.generate','active','{}',now()),
      ('${plainRoute}','text.generate','active','{}',now());
  `);

  // Existing offers default to false.
  assert.equal(await one(`select bool_or(trusted_execution) as value from public.v2_providers`), false);
  await db.exec(`update public.v2_providers set trusted_execution = true where provider_slug = 'enclave'`);

  await db.exec('set role service_role');
  const snapshot = await one(`select public.gateway_fetch_public_catalog_at('lab/model',array['text.generate'],now()) as value`);
  const flags = Object.fromEntries(snapshot.providerRows.map((row) => [row.provider_slug, row.trusted_execution]));
  assert.deepEqual(flags, { enclave: true, plain: false });
  assert.equal(snapshot.variants[0].providers.length, 2);
  console.log('provider trusted execution: ok');
} finally {
  await db.close();
}
