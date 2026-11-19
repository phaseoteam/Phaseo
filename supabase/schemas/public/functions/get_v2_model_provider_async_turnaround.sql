CREATE OR REPLACE FUNCTION public.get_v2_model_provider_async_turnaround (
  p_model_slug  text,
  p_window_days integer DEFAULT 7,
  p_min_jobs    integer DEFAULT 20
)
  RETURNS TABLE (
    provider_id       text,
    async_tier        text,
    jobs              bigint,
    completed_jobs    bigint,
    p50_turnaround_ms numeric,
    p90_turnaround_ms numeric,
    within_window_pct numeric,
    last_completed_at timestamp with time zone
  )
  LANGUAGE sql
  STABLE
  SECURITY DEFINER
  SET search_path TO ''
  AS $function$
  with params as (
    select
      model.model_slug,
      greatest(1, least(coalesce(p_window_days, 7), 90))::integer as window_days,
      greatest(1, coalesce(p_min_jobs, 20))::integer as min_jobs,
      now() as now_ts
    from public.v2_models model
    where model.model_slug = lower(trim(p_model_slug))
      and model.hidden = false
      and model.status <> 'disabled'
  ),
  aggregates as (
    select
      fact.provider_slug as provider_id,
      fact.async_tier,
      count(*)::bigint as jobs,
      count(*) filter (where fact.outcome = 'completed')::bigint as completed_jobs,
      percentile_cont(0.5) within group (order by fact.turnaround_ms)
        filter (where fact.outcome = 'completed' and fact.turnaround_ms is not null)::numeric as p50_turnaround_ms,
      percentile_cont(0.9) within group (order by fact.turnaround_ms)
        filter (where fact.outcome = 'completed' and fact.turnaround_ms is not null)::numeric as p90_turnaround_ms,
      -- Cancelled jobs are the customer's doing, not the provider's, so they are not counted.
      count(*) filter (where fact.outcome <> 'cancelled' and fact.within_window is true)::numeric as within_window_jobs,
      count(*) filter (where fact.outcome <> 'cancelled' and fact.within_window is not null)::numeric as windowed_jobs,
      max(fact.observed_completed_at) filter (where fact.outcome = 'completed') as last_completed_at,
      max(params.min_jobs) as min_jobs
    from public.v2_async_job_facts fact
    join params on fact.model_slug = params.model_slug
    where fact.observed_completed_at >= params.now_ts - make_interval(days => params.window_days)
    group by fact.provider_slug, fact.async_tier
  )
  select
    aggregate.provider_id,
    aggregate.async_tier,
    aggregate.jobs,
    aggregate.completed_jobs,
    case when aggregate.completed_jobs >= aggregate.min_jobs then round(aggregate.p50_turnaround_ms, 0) else null end,
    case when aggregate.completed_jobs >= aggregate.min_jobs then round(aggregate.p90_turnaround_ms, 0) else null end,
    case when aggregate.windowed_jobs >= aggregate.min_jobs
      then round(aggregate.within_window_jobs / aggregate.windowed_jobs * 100, 2)
      else null end,
    aggregate.last_completed_at
  from aggregates aggregate
  order by aggregate.jobs desc, aggregate.provider_id, aggregate.async_tier;
$function$;

GRANT EXECUTE ON FUNCTION "public"."get_v2_model_provider_async_turnaround"(text, integer, integer) TO "service_role";

COMMENT ON FUNCTION "public"."get_v2_model_provider_async_turnaround"(text, integer, integer) IS 'Time to result for async jobs (background Responses windows, provider Batch) per provider and async tier: P50/P90 turnaround of completed jobs and the share of finished, failed or expired jobs completed inside their window. Percentiles are null below p_min_jobs completed jobs; the share is null below p_min_jobs non-cancelled jobs.';

REVOKE ALL ON FUNCTION "public"."get_v2_model_provider_async_turnaround"(text, integer, integer) FROM "postgres";

GRANT EXECUTE ON FUNCTION "public"."get_v2_model_provider_async_turnaround"(text, integer, integer) TO "postgres";

REVOKE ALL ON FUNCTION "public"."get_v2_model_provider_async_turnaround"(text, integer, integer) FROM PUBLIC, "anon", "authenticated";
