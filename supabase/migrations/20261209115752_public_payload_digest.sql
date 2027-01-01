-- Content digests for the public site's heaviest catalogue reads, so web-api can keep
-- shared copies and re-download a payload only when its content changed (Supabase egress).

CREATE OR REPLACE FUNCTION public.get_public_payload_digest (
  p_kind text,
  p_args jsonb DEFAULT '{}'::jsonb
)
  RETURNS text
  LANGUAGE plpgsql
  STABLE
  SET search_path TO ''
  AS $function$
declare
  v_args jsonb := coalesce(p_args, '{}'::jsonb);
  v_model_slug text := nullif(v_args ->> 'model_slug', '');
  v_model_slugs text[];
  v_digest text;
begin
  -- Content digests for the public site's heaviest catalogue reads. web-api asks for the
  -- digest (32 bytes) and downloads the payload only when its shared copy was built from
  -- different content, which keeps the copy exact while cutting billed Supabase egress.
  -- Each digest covers everything the matching read returns; row order does not matter.
  if p_kind = 'model_pricing' then
    select md5(coalesce(string_agg(md5(row_value::text), '' order by md5(row_value::text)), ''))
      into v_digest
      from public.get_v2_model_pricing(
        v_model_slug,
        nullif(v_args ->> 'region', ''),
        nullif(v_args ->> 'service_tier', ''),
        coalesce((v_args ->> 'include_external')::boolean, false)
      ) as pricing(row_value);
  elsif p_kind = 'subscription_catalogue' then
    select md5(
      coalesce((select string_agg(md5(row_value::text), '' order by md5(row_value::text))
        from public.get_v2_subscription_catalogue(
          nullif(v_args ->> 'plan_id', ''),
          v_model_slug,
          coalesce((v_args ->> 'include_hidden')::boolean, false)
        ) as catalogue(row_value)), '')
      || '|' ||
      coalesce((select string_agg(md5(to_jsonb(usage)::text), '' order by md5(to_jsonb(usage)::text))
        from public.get_v2_subscription_model_usage(v_model_slug, nullif(v_args ->> 'plan_id', '')) as usage), '')
    ) into v_digest;
  elsif p_kind = 'model_benchmarks' then
    select md5(coalesce(string_agg(md5(to_jsonb(result)::text), '' order by md5(to_jsonb(result)::text)), ''))
      into v_digest
      from public.get_v2_model_benchmarks(v_model_slug) as result;
  elsif p_kind = 'model_benchmark_profile' then
    select md5(coalesce(string_agg(md5(to_jsonb(result)::text), '' order by md5(to_jsonb(result)::text)), ''))
      into v_digest
      from public.get_model_benchmark_profile(v_model_slug) as result;
  elsif p_kind = 'model_pricing_sources' then
    -- Every row web-api's pricing sources read for these models (routes, their SKUs, billable
    -- meters, effective capabilities and providers), before any time-window filtering.
    select coalesce(array_agg(value), '{}'::text[]) into v_model_slugs
      from jsonb_array_elements_text(coalesce(v_args -> 'model_slugs', '[]'::jsonb)) as slugs(value);
    with routes as (
      select route.* from public.v2_model_provider_routes route where route.model_slug = any(v_model_slugs)
    ), skus as (
      select sku.* from public.v2_pricing_skus sku where sku.provider_model_id in (select provider_model_id from routes)
    ), digests as (
      select md5(to_jsonb(route)::text) as value from routes route
      union all select md5(to_jsonb(sku)::text) from skus sku
      union all select md5(to_jsonb(meter)::text) from public.v2_pricing_sku_meters meter
        where meter.billable and meter.sku_id in (select sku_id from skus)
      union all select md5(to_jsonb(capability)::text) from public.v2_effective_route_capabilities capability
        where capability.provider_model_id in (select provider_model_id from routes)
      union all select md5(to_jsonb(provider)::text) from public.v2_providers provider
        where provider.provider_slug in (select provider_slug from routes)
    )
    select md5(coalesce(string_agg(value, '' order by value), '')) into v_digest from digests;
  else
    raise exception using errcode = '22023', message = 'unknown_payload_digest_kind';
  end if;
  return v_digest;
end;
$function$;

REVOKE ALL ON FUNCTION "public"."get_public_payload_digest"(text, jsonb) FROM PUBLIC, "anon", "authenticated";

REVOKE ALL ON FUNCTION "public"."get_public_payload_digest"(text, jsonb) FROM "postgres";

GRANT EXECUTE ON FUNCTION "public"."get_public_payload_digest"(text, jsonb) TO "postgres";

GRANT EXECUTE ON FUNCTION "public"."get_public_payload_digest"(text, jsonb) TO "service_role";
