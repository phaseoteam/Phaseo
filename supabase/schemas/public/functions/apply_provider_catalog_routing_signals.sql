CREATE OR REPLACE FUNCTION public.apply_provider_catalog_routing_signals (
  p_provider_slug   text,
  p_routing_signals jsonb
)
  RETURNS integer
  LANGUAGE plpgsql
  SET search_path TO 'public'
  AS $function$
declare
  native_inference jsonb := p_routing_signals -> 'nativeInference';
  derank_ids text[];
  lower_ids text[];
  restore_ids text[];
  override_value jsonb;
begin
  -- Applies fresh routing-rank signals to the provider's existing catalog routes when the
  -- feed itself is unchanged, under the same rules as promote_provider_catalog_candidate:
  -- native_inference=false adds a sync-owned derank unless a degraded override exists;
  -- native_inference=true clears only a sync-owned override. Only active is lowered, and
  -- only rows the sync lowered are restored. A missing signal changes nothing.
  if jsonb_typeof(native_inference) is distinct from 'object' then return 0; end if;

  -- A catalog edit or review queued after this poll started will re-run the full sync with
  -- fresh signals. Skip, so this poll cannot replay a stale rank over that edit. The source
  -- lock serialises with save_provider_catalog_overrides.
  perform 1 from public.provider_catalog_sources source
  where source.provider_slug = p_provider_slug and source.status = 'active'
    and source.management_mode = 'remote' and not source.refresh_requested
  for update;
  if not found then return 0; end if;

  -- Lock the routes before reading their overrides, so a concurrent operator override is
  -- either seen here or waits for this transaction. The selection then reads the newest rows.
  perform 1 from public.v2_model_provider_routes route
  where route.provider_slug = p_provider_slug
    and route.metadata ->> 'managed_by' = 'provider_catalog'
    and native_inference ? route.provider_model_slug
  order by route.provider_model_id
  for update;

  -- Catalogue tables bump the routing revision per statement, so only update changed rows.
  select coalesce(array_agg(route.provider_model_id) filter (
           where native_inference ->> route.provider_model_slug = 'false'
             and route.metadata -> 'routing_override' ->> 'status' is distinct from 'degraded'), '{}'),
         -- An existing degraded override the signal keeps, on a route or child still ranked active.
         coalesce(array_agg(route.provider_model_id) filter (
           where route.metadata -> 'routing_override' ->> 'status' = 'degraded'
             and not (native_inference ->> route.provider_model_slug = 'true'
               and route.metadata -> 'routing_override' ->> 'set_by' = 'provider_catalog_sync')
             and (route.status = 'active'
               or exists (select 1 from public.v2_route_capabilities capability
                 where capability.provider_model_id = route.provider_model_id and capability.status = 'active'
                   and capability.capability_id = public.canonical_routing_capability_id(capability.capability_id)
                   and capability.metadata ->> 'managed_by' = 'provider_catalog')
               or exists (select 1 from public.v2_route_variants variant
                 where variant.provider_model_id = route.provider_model_id and variant.status = 'active'
                   and variant.metadata ->> 'managed_by' = 'provider_catalog'))), '{}'),
         coalesce(array_agg(route.provider_model_id) filter (
           where native_inference ->> route.provider_model_slug = 'true'
             and route.metadata -> 'routing_override' ->> 'set_by' = 'provider_catalog_sync'), '{}')
    into derank_ids, lower_ids, restore_ids
  from public.v2_model_provider_routes route
  where route.provider_slug = p_provider_slug
    and route.metadata ->> 'managed_by' = 'provider_catalog'
    and native_inference ? route.provider_model_slug;
  if cardinality(derank_ids) + cardinality(lower_ids) + cardinality(restore_ids) = 0 then return 0; end if;

  if cardinality(derank_ids) > 0 then
    override_value := jsonb_build_object('status', 'degraded', 'reason', 'native_inference=false',
      'source', p_routing_signals ->> 'source', 'set_at', to_char(now() at time zone 'UTC', 'YYYY-MM-DD'),
      'set_by', 'provider_catalog_sync');
    update public.v2_model_provider_routes route
    set status = case when route.status = 'active' then 'degraded' else route.status end,
        metadata = route.metadata || jsonb_build_object('routing_override', override_value), updated_at = now()
    where route.provider_model_id = any(derank_ids)
      and route.metadata -> 'routing_override' ->> 'status' is distinct from 'degraded';
  end if;

  if cardinality(lower_ids) > 0 then
    -- Keep the override's metadata as it is; only the rank changes.
    update public.v2_model_provider_routes route set status = 'degraded', updated_at = now()
    where route.provider_model_id = any(lower_ids) and route.status = 'active'
      and route.metadata -> 'routing_override' ->> 'status' = 'degraded';
  end if;

  if cardinality(derank_ids) + cardinality(lower_ids) > 0 then
    -- Children lowered here are marked, so a later restore never undoes an operator's own derank.
    update public.v2_route_capabilities capability set status = 'degraded',
      metadata = capability.metadata || jsonb_build_object('routing_derank_set_by', 'provider_catalog_sync'), updated_at = now()
    where capability.provider_model_id = any(derank_ids || lower_ids) and capability.status = 'active'
      and capability.capability_id = public.canonical_routing_capability_id(capability.capability_id)
      and capability.metadata ->> 'managed_by' = 'provider_catalog';
    update public.v2_route_variants variant set status = 'degraded',
      metadata = variant.metadata || jsonb_build_object('routing_derank_set_by', 'provider_catalog_sync'), updated_at = now()
    where variant.provider_model_id = any(derank_ids || lower_ids) and variant.status = 'active'
      and variant.metadata ->> 'managed_by' = 'provider_catalog';
  end if;

  if cardinality(restore_ids) > 0 then
    -- Promote reports a ready, released offer as 'available'; only those return to active.
    -- A staged route keeps routing off and its internal scope: only its rank returns.
    update public.v2_model_provider_routes route
    set status = case when route.status = 'degraded'
          and route.provider_availability_status = 'available' then 'active' else route.status end,
        metadata = route.metadata - 'routing_override', updated_at = now()
    where route.provider_model_id = any(restore_ids)
      and route.metadata -> 'routing_override' ->> 'set_by' = 'provider_catalog_sync';
    update public.v2_route_capabilities capability
    set status = case when route.routing_enabled then 'active' else 'internal_testing' end,
      metadata = capability.metadata - 'routing_derank_set_by', updated_at = now()
    from public.v2_model_provider_routes route
    where route.provider_model_id = capability.provider_model_id
      and route.provider_model_id = any(restore_ids) and route.status = 'active'
      and not route.metadata ? 'routing_override'
      and capability.status = 'degraded'
      and capability.metadata ->> 'routing_derank_set_by' = 'provider_catalog_sync'
      and capability.capability_id = public.canonical_routing_capability_id(capability.capability_id)
      and capability.metadata ->> 'managed_by' = 'provider_catalog';
    update public.v2_route_variants variant set status = 'active',
      metadata = variant.metadata - 'routing_derank_set_by', updated_at = now()
    from public.v2_model_provider_routes route
    where route.provider_model_id = variant.provider_model_id
      and route.provider_model_id = any(restore_ids) and route.status = 'active'
      and not route.metadata ? 'routing_override'
      and variant.status = 'degraded' and variant.routing_enabled
      and variant.metadata ->> 'routing_derank_set_by' = 'provider_catalog_sync'
      and variant.metadata ->> 'managed_by' = 'provider_catalog';
  end if;

  return cardinality(derank_ids) + cardinality(lower_ids) + cardinality(restore_ids);
end;
$function$;

GRANT EXECUTE ON FUNCTION "public"."apply_provider_catalog_routing_signals"(text, jsonb) TO "service_role";

REVOKE ALL ON FUNCTION "public"."apply_provider_catalog_routing_signals"(text, jsonb) FROM "postgres";

GRANT EXECUTE ON FUNCTION "public"."apply_provider_catalog_routing_signals"(text, jsonb) TO "postgres";

REVOKE ALL ON FUNCTION "public"."apply_provider_catalog_routing_signals"(text, jsonb) FROM PUBLIC, "anon", "authenticated";
