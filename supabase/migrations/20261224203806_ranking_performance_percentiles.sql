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
  with samples as (
    select
      coalesce(f.routed_model_slug, f.requested_model_slug) as model_id,
      r.provider_slug as provider,
      f.success, f.latency_ms, f.throughput
    from public.reporting_request_facts f
    join public.v2_model_provider_routes r on r.provider_model_id = f.provider_model_id
    -- Rolling elapsed hours, including the lower bound and excluding future events.
    where f.occurred_at >= now() - make_interval(hours => greatest(p_hours, 1))
      and f.occurred_at < now()
      and lower(coalesce(f.routed_model_slug, f.requested_model_slug)) not in ('unknown', 'other')
      and r.provider_slug <> ''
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

CREATE OR REPLACE FUNCTION public.get_public_model_rankings (
  p_time_range text    DEFAULT 'week'::text,
  p_metric     text    DEFAULT 'tokens'::text,
  p_limit      integer DEFAULT 50
)
  RETURNS TABLE (
    model_id          text,
    provider          text,
    requests          bigint,
    total_tokens      bigint,
    input_tokens      bigint,
    output_tokens     bigint,
    total_cost_usd    numeric,
    median_latency_ms numeric,
    median_throughput numeric,
    success_rate      numeric,
    rank              integer,
    prev_rank         integer,
    trend             text
  )
  LANGUAGE sql
  STABLE
  SET search_path TO 'public'
  AS $function$
  with bounds as (
    select
      case p_time_range when 'today' then current_date when 'month' then current_date - 30 when 'year' then current_date - 365 else current_date - 7 end as since_date,
      case p_time_range when 'today' then current_date - 1 when 'month' then current_date - 60 when 'year' then current_date - 730 else current_date - 14 end as previous_since,
      case p_time_range when 'today' then current_date when 'month' then current_date - 30 when 'year' then current_date - 365 else current_date - 7 end as previous_until
  ),
  meters as (
    select meter.rollup_id,
      sum(meter.quantity) filter (where meter.meter_key in ('input_tokens','output_tokens'))::bigint as total_tokens,
      sum(meter.quantity) filter (where meter.meter_key = 'input_tokens')::bigint as input_tokens,
      sum(meter.quantity) filter (where meter.meter_key = 'output_tokens')::bigint as output_tokens
    from public.v2_public_usage_daily_meters meter
    -- Broad yearly rankings keep the efficient full meter aggregate. For
    -- shorter periods, exclude historical meters before grouping.
    where p_time_range = 'year' or exists (
      select 1 from public.reporting_usage_daily scoped cross join bounds
      where scoped.rollup_id = meter.rollup_id
        and scoped.usage_date >= bounds.previous_since
        and lower(scoped.model_slug) not in ('unknown','other')
    )
    group by meter.rollup_id
  ),
  all_periods as (
    select usage.usage_date, usage.model_slug, route.provider_slug as provider,
      usage.requests, usage.successful_requests,
      coalesce(meter.total_tokens,0) as total_tokens,
      coalesce(meter.input_tokens,0) as input_tokens,
      coalesce(meter.output_tokens,0) as output_tokens
    from public.reporting_usage_daily usage
    left join public.v2_model_provider_routes route on route.provider_model_id = usage.provider_model_id
    left join meters meter on meter.rollup_id = usage.rollup_id
    cross join bounds
    where usage.usage_date >= bounds.previous_since
      and lower(usage.model_slug) not in ('unknown','other')
  ),
  current_period as (
    select row.model_slug, coalesce(row.provider,'unknown') as provider,
      sum(row.requests)::bigint as requests, sum(row.successful_requests)::bigint as successes,
      sum(row.total_tokens)::bigint as total_tokens, sum(row.input_tokens)::bigint as input_tokens,
      sum(row.output_tokens)::bigint as output_tokens
    from all_periods row cross join bounds where row.usage_date >= bounds.since_date
    group by row.model_slug, coalesce(row.provider,'unknown')
  ),
  previous_period as (
    select row.model_slug, coalesce(row.provider,'unknown') as provider,
      sum(row.requests)::bigint as requests, sum(row.total_tokens)::bigint as total_tokens
    from all_periods row cross join bounds
    where row.usage_date >= bounds.previous_since and row.usage_date < bounds.previous_until
    group by row.model_slug, coalesce(row.provider,'unknown')
  ),
  current_ranked as (
    select current_period.*, row_number() over (order by case p_metric when 'requests' then requests::numeric when 'cost' then 0 else total_tokens::numeric end desc, model_slug, provider)::integer as position
    from current_period where requests > 0
  ),
  previous_ranked as (
    select previous_period.*, row_number() over (order by case p_metric when 'requests' then requests::numeric when 'cost' then 0 else total_tokens::numeric end desc, model_slug, provider)::integer as position
    from previous_period where requests > 0
  )
  select current.model_slug, current.provider, current.requests, current.total_tokens,
    current.input_tokens, current.output_tokens, 0::numeric,
    -- Daily sums cannot establish medians. Preserve the nullable RPC fields.
    null::numeric as median_latency_ms, null::numeric as median_throughput,
    round(current.successes::numeric / nullif(current.requests,0), 4),
    current.position, previous.position,
    case when previous.position is null then 'new' when current.position < previous.position then 'up' when current.position > previous.position then 'down' else 'same' end
  from current_ranked current
  left join previous_ranked previous using (model_slug, provider)
  order by current.position
  limit greatest(1, least(coalesce(p_limit,50),250));
$function$;
