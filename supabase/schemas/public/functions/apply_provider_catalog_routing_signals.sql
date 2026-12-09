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
  restore_ids text[];
  override_value jsonb;
begin
  -- Applies fresh routing-rank signals to the provider's existing catalog routes when the
  -- feed itself is unchanged, under the same rules as promote_provider_catalog_candidate:
  -- native_inference=false adds a sync-owned derank unless a degraded override exists;
  -- native_inference=true clears only a sync-owned override. Only active is lowered and
  -- only a ready route lowered by that override is restored. A missing signal changes nothing.
  if jsonb_typeof(native_inference) is distinct from 'object' then return 0; end if;

  -- Catalogue tables bump the routing revision per statement, so only update changed rows.
  select coalesce(array_agg(route.provider_model_id) filter (
           where native_inference ->> route.provider_model_slug = 'false'
             and route.metadata -> 'routing_override' ->> 'status' is distinct from 'degraded'), '{}'),
         coalesce(array_agg(route.provider_model_id) filter (
           where native_inference ->> route.provider_model_slug = 'true'
             and route.metadata -> 'routing_override' ->> 'set_by' = 'provider_catalog_sync'), '{}')
    into derank_ids, restore_ids
  from public.v2_model_provider_routes route
  where route.provider_slug = p_provider_slug
    and route.metadata ->> 'managed_by' = 'provider_catalog'
    and native_inference ? route.provider_model_slug;
  if cardinality(derank_ids) + cardinality(restore_ids) = 0 then return 0; end if;

  if cardinality(derank_ids) > 0 then
    override_value := jsonb_build_object('status', 'degraded', 'reason', 'native_inference=false',
      'source', p_routing_signals ->> 'source', 'set_at', to_char(now() at time zone 'UTC', 'YYYY-MM-DD'),
      'set_by', 'provider_catalog_sync');
    update public.v2_model_provider_routes route
    set status = case when route.status = 'active' then 'degraded' else route.status end,
        metadata = route.metadata || jsonb_build_object('routing_override', override_value), updated_at = now()
    where route.provider_model_id = any(derank_ids);
    update public.v2_route_capabilities capability set status = 'degraded', updated_at = now()
    where capability.provider_model_id = any(derank_ids) and capability.status = 'active'
      and capability.capability_id = public.canonical_routing_capability_id(capability.capability_id)
      and capability.metadata ->> 'managed_by' = 'provider_catalog';
    update public.v2_route_variants variant set status = 'degraded', updated_at = now()
    where variant.provider_model_id = any(derank_ids) and variant.status = 'active'
      and variant.metadata ->> 'managed_by' = 'provider_catalog';
  end if;

  if cardinality(restore_ids) > 0 then
    -- Promote reports a ready, released offer as 'available'; only those return to active.
    update public.v2_model_provider_routes route
    set status = case when route.status = 'degraded' and route.routing_enabled
          and route.provider_availability_status = 'available' then 'active' else route.status end,
        metadata = route.metadata - 'routing_override', updated_at = now()
    where route.provider_model_id = any(restore_ids);
    update public.v2_route_capabilities capability set status = 'active', updated_at = now()
    from public.v2_model_provider_routes route
    where route.provider_model_id = capability.provider_model_id
      and route.provider_model_id = any(restore_ids) and route.status = 'active'
      and capability.status = 'degraded'
      and capability.capability_id = public.canonical_routing_capability_id(capability.capability_id)
      and capability.metadata ->> 'managed_by' = 'provider_catalog';
    update public.v2_route_variants variant set status = 'active', updated_at = now()
    from public.v2_model_provider_routes route
    where route.provider_model_id = variant.provider_model_id
      and route.provider_model_id = any(restore_ids) and route.status = 'active'
      and variant.status = 'degraded' and variant.routing_enabled
      and variant.metadata ->> 'managed_by' = 'provider_catalog';
  end if;

  return cardinality(derank_ids) + cardinality(restore_ids);
end;
$function$;

GRANT EXECUTE ON FUNCTION "public"."apply_provider_catalog_routing_signals"(text, jsonb) TO "service_role";

REVOKE ALL ON FUNCTION "public"."apply_provider_catalog_routing_signals"(text, jsonb) FROM "postgres";

GRANT EXECUTE ON FUNCTION "public"."apply_provider_catalog_routing_signals"(text, jsonb) TO "postgres";

REVOKE ALL ON FUNCTION "public"."apply_provider_catalog_routing_signals"(text, jsonb) FROM PUBLIC, "anon", "authenticated";
