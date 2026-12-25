CREATE OR REPLACE FUNCTION public.get_public_fastest_models (
  p_days  integer DEFAULT 30,
  p_limit integer DEFAULT 20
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
  SET search_path TO ''
  AS $function$
  -- Require three public requests per route and a positive median for each board.
  with eligible as (
    select performance.*
    from public.get_public_model_performance(
      greatest(1, least(coalesce(p_days, 30), 365)) * 24,
      3
    ) performance
    where performance.model_id not in (
      select decision.model_slug from public.public_decision_only_models() decision
    )
  ), bounds as (
    select greatest(1, least(coalesce(p_limit, 20), 100)) as per_metric
  )
  -- Return routes that qualify for both boards only once.
  (select * from eligible where median_throughput > 0
   order by median_throughput desc, requests desc, model_id, provider
   limit (select per_metric from bounds))
  union
  (select * from eligible where median_latency_ms > 0
   order by median_latency_ms, requests desc, model_id, provider
   limit (select per_metric from bounds))
  order by requests desc, model_id, provider;
$function$;

GRANT EXECUTE ON FUNCTION "public"."get_public_fastest_models"(integer, integer) TO "service_role";

REVOKE ALL ON FUNCTION "public"."get_public_fastest_models"(integer, integer) FROM "postgres";

GRANT EXECUTE ON FUNCTION "public"."get_public_fastest_models"(integer, integer) TO "postgres";

REVOKE ALL ON FUNCTION "public"."get_public_fastest_models"(integer, integer) FROM PUBLIC, "anon", "authenticated";
