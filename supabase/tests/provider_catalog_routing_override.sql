begin;

insert into public.v2_service_tiers (service_tier_slug, display_name) values ('standard', 'Standard') on conflict do nothing;
insert into public.v2_meter_definitions (meter_key, display_name, modality, direction, unit)
values ('input_tokens', 'Input tokens', 'text', 'input', 'token') on conflict do nothing;
insert into public.v2_providers (provider_slug, name, status, base_url, metadata)
values ('catalog-rank-test', 'Catalog rank test', 'not_ready', 'https://example.invalid',
  '{"self_serve":{"provider_review_status":"approved"},"adapter_ready":true,"credentials_ready":true}');
insert into public.provider_catalog_sources (provider_slug, management_mode)
values ('catalog-rank-test', 'managed');
insert into public.v2_labs(lab_slug,name) values('catalog-rank-test','Rank test');
insert into public.v2_models(model_slug,lab_slug,name,hidden,metadata)
select 'catalog-rank-test/'||slug,'catalog-rank-test',slug,true,
  '{"provider_catalog_owner":"catalog-rank-test","created_from_provider_proposal":true}'::jsonb
from unnest(array['resold','native','admin']) slug;

do $test$
declare
  sync_run uuid;
  offer jsonb := '{"name":"Rank model","inputModalities":["text"],"outputModalities":["text"],"availability":"ready","capabilities":[{"id":"responses","parameters":["temperature"]}],"pricing":[{"meterKey":"input_tokens","modality":"text","direction":"input","unit":"token","unitQuantity":1000000,"priceNanos":100000000,"displayLabel":"Input","displayUnit":"1M tokens","conditions":[]}]}';
  signals jsonb := '{"source":"https://api.empiriolabs.ai/v1/models","nativeInference":{"resold":false,"native":true}}';
  document jsonb;
  operator_override jsonb := '{"status":"degraded","reason":"operator derank","set_at":"2026-12-09","set_by":"admin"}';
begin
  document := jsonb_build_array(
    offer || '{"id":"catalog-rank-test/resold","providerModelSlug":"resold"}' || jsonb_build_object('routingSignals', signals),
    offer || '{"id":"catalog-rank-test/native","providerModelSlug":"native"}' || jsonb_build_object('routingSignals', signals),
    offer || '{"id":"catalog-rank-test/admin","providerModelSlug":"admin"}');
  sync_run := gen_random_uuid();
  insert into public.provider_catalog_sync_runs (id,provider_slug,trigger) values (sync_run,'catalog-rank-test','manual');
  perform public.apply_provider_catalog_snapshot('catalog-rank-test',sync_run,document);

  -- native_inference=false: route, capability and variant are last resort and say why.
  assert (select status='degraded' and routing_enabled and metadata->'routing_override'->>'reason'='native_inference=false'
    from public.v2_model_provider_routes where provider_slug='catalog-rank-test' and provider_model_slug='resold');
  assert (select bool_and(cap.status='degraded') from public.v2_route_capabilities cap join public.v2_model_provider_routes route using(provider_model_id)
    where route.provider_slug='catalog-rank-test' and route.provider_model_slug='resold' and cap.capability_id='text.generate');
  assert (select variant.status='degraded' from public.v2_route_variants variant join public.v2_model_provider_routes route using(provider_model_id)
    where route.provider_slug='catalog-rank-test' and route.provider_model_slug='resold');
  -- native_inference=true and a missing signal stay active.
  assert (select count(*)=2 from public.v2_model_provider_routes where provider_slug='catalog-rank-test'
    and provider_model_slug in ('native','admin') and status='active' and not metadata ? 'routing_override');
  -- The signal never reaches stored model snapshots.
  assert not exists(select 1 from public.provider_catalog_sync_models where run_id=sync_run and metadata::text like '%routingSignals%');

  -- An operator derank survives the next sync, and its metadata is kept.
  update public.v2_model_provider_routes set status='degraded',
    metadata=metadata||jsonb_build_object('routing_override',operator_override)
  where provider_slug='catalog-rank-test' and provider_model_slug='admin';
  sync_run := gen_random_uuid();
  insert into public.provider_catalog_sync_runs (id,provider_slug,trigger) values (sync_run,'catalog-rank-test','manual');
  perform public.apply_provider_catalog_snapshot('catalog-rank-test',sync_run,document);
  assert (select status='degraded' and metadata->'routing_override'=operator_override
    from public.v2_model_provider_routes where provider_slug='catalog-rank-test' and provider_model_slug='admin');
  assert (select bool_and(cap.status='degraded') from public.v2_route_capabilities cap join public.v2_model_provider_routes route using(provider_model_id)
    where route.provider_slug='catalog-rank-test' and route.provider_model_slug='admin' and cap.capability_id='text.generate');

  -- A disabled offer is never upgraded to last resort.
  document := jsonb_set(document,'{2,availability}','"not_ready"');
  sync_run := gen_random_uuid();
  insert into public.provider_catalog_sync_runs (id,provider_slug,trigger) values (sync_run,'catalog-rank-test','manual');
  perform public.apply_provider_catalog_snapshot('catalog-rank-test',sync_run,document);
  assert (select status='disabled' and not routing_enabled from public.v2_model_provider_routes
    where provider_slug='catalog-rank-test' and provider_model_slug='admin');
end
$test$;

rollback;
