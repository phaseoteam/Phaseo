CREATE OR REPLACE FUNCTION public.get_public_model_performance (
  p_hours        integer DEFAULT 24,
  p_min_requests integer DEFAULT 0
)
  RETURNS TABLE (
    model_id           text,
    provider           text,
    requests           bigint,
    cost_per_1m_tokens numeric,
    median_latency_ms  numeric,
    p95_latency_ms     numeric,
    median_throughput  numeric,
    success_rate       numeric
  )
  LANGUAGE sql
  STABLE
  -- Only the aggregate is public. Request facts remain restricted.
  SECURITY DEFINER
  SET search_path TO ''
  AS $function$
  -- Check current visibility once per route. Each provider_model_id is unique.
  with visible_routes as materialized (
    select r.model_slug, r.provider_model_id, r.provider_slug
    from public.v2_model_provider_routes r
    where r.provider_slug <> ''
      and lower(r.model_slug) not in ('unknown', 'other')
      and public.public_reporting_route_is_visible(r.model_slug, r.provider_model_id)
  ), samples as (
    select r.model_slug as model_id, r.provider_slug as provider,
      f.success, f.latency_ms, f.throughput
    from public.v2_request_facts f
    join visible_routes r on r.provider_model_id = f.provider_model_id
      and r.model_slug = coalesce(f.routed_model_slug, f.requested_model_slug)
    where f.public_reporting_allowed
      -- The fastest-models board supports up to 365 rolling days.
      and f.occurred_at >= now() - make_interval(hours => least(greatest(p_hours, 1), 365 * 24))
      and f.occurred_at < now()
  )
  select
    s.model_id, s.provider, count(*) as requests,
    -- Keep cost redacted as in the public usage view.
    0::numeric as cost_per_1m_tokens,
    percentile_cont(0.5) within group (order by s.latency_ms)::numeric as median_latency_ms,
    percentile_cont(0.95) within group (order by s.latency_ms)::numeric as p95_latency_ms,
    percentile_cont(0.5) within group (order by s.throughput)::numeric as median_throughput,
    round(avg(s.success::int), 4) as success_rate
  from samples s
  group by s.model_id, s.provider
  having count(*) >= p_min_requests
  order by requests desc, s.model_id, s.provider;
$function$;

GRANT EXECUTE ON FUNCTION "public"."get_public_model_performance"(integer, integer) TO PUBLIC, "anon", "authenticated";

GRANT EXECUTE ON FUNCTION "public"."get_public_model_performance"(integer, integer) TO "service_role";

REVOKE ALL ON FUNCTION "public"."get_public_model_performance"(integer, integer) FROM "postgres";

GRANT EXECUTE ON FUNCTION "public"."get_public_model_performance"(integer, integer) TO "postgres";
