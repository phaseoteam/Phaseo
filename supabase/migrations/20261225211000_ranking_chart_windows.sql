CREATE OR REPLACE FUNCTION public.get_public_unique_user_timeseries (
  p_time_range  text    DEFAULT 'year'::text,
  p_bucket_size text    DEFAULT 'week'::text,
  p_top_n       integer DEFAULT 10
)
  RETURNS TABLE (
    bucket   timestamp with time zone,
    model_id text,
    requests bigint,
    tokens   bigint,
    users    bigint,
    colour   text
  )
  LANGUAGE plpgsql
  STABLE
  SET search_path TO 'public', 'pg_temp'
  SET timezone TO 'UTC'
  AS $function$
#variable_conflict use_column
declare
  v_days integer := case p_time_range
    when 'today' then 1 when 'week' then 7 when '4w' then 28
    when 'month' then 30 when 'year' then 365 end;
begin
  if v_days is null or p_bucket_size is null or p_bucket_size not in ('day', 'week', 'month') then
    raise exception 'Unsupported ranking period or bucket' using errcode = '22023';
  end if;

  return query
  with actor_rows as (
    select
      case
        when p_bucket_size = 'month' then date_trunc('month', d.day_bucket::timestamp)::timestamptz
        when p_bucket_size = 'day' then d.day_bucket::timestamptz
        else date_trunc('week', d.day_bucket::timestamp)::timestamptz
      end as time_bucket,
      d.model_id,
      d.actor_hash,
      sum(d.requests)::bigint as req_count,
      sum(d.tokens)::bigint as tok_count
    from public.reporting_model_user_usage_daily d
    where d.day_bucket between current_date - v_days + 1 and current_date
      and lower(d.model_id) not in ('unknown', 'other')
      -- Decision-only models are ranked on the Decisions page.
      and d.model_id not in (select decision.model_slug from public.public_decision_only_models() decision)
    group by 1, 2, 3
  ),
  base as (
    select
      ar.time_bucket,
      ar.model_id,
      sum(ar.req_count)::bigint as req_count,
      sum(ar.tok_count)::bigint as tok_count,
      count(distinct ar.actor_hash)::bigint as user_count
    from actor_rows ar
    group by ar.time_bucket, ar.model_id
  ),
  ranked_base as (
    select
      b.*,
      row_number() over (
        partition by b.time_bucket
        order by b.user_count desc, b.tok_count desc, b.req_count desc, b.model_id
      ) as bucket_rank
    from base b
    where b.user_count > 0
  ),
  bucketed as (
    select
      ar.time_bucket,
      case
        when rb.bucket_rank <= greatest(p_top_n, 1) then ar.model_id
        else 'Other'
      end as model_group,
      sum(ar.req_count)::bigint as req_count,
      sum(ar.tok_count)::bigint as tok_count,
      count(distinct ar.actor_hash)::bigint as user_count
    from actor_rows ar
    left join ranked_base rb
      on rb.time_bucket = ar.time_bucket
      and rb.model_id = ar.model_id
    group by ar.time_bucket, model_group
  )
  select
    b.time_bucket as bucket,
    b.model_group as model_id,
    b.req_count as requests,
    b.tok_count as tokens,
    b.user_count as users,
    case
      when b.model_group = 'Other' then null
      else org.colour
    end as colour
  from bucketed b
  left join private.v2_rpc_models_compat dm on dm.model_id = b.model_group
  left join private.v2_rpc_labs_compat org on dm.organisation_id = org.organisation_id
  where b.user_count > 0
  order by b.time_bucket, b.user_count desc, b.tok_count desc;
end;
$function$;

CREATE OR REPLACE FUNCTION public.get_public_unique_user_timeseries_json(
  p_time_range text, p_bucket_size text, p_top_n integer
) RETURNS jsonb LANGUAGE sql STABLE SET search_path TO '' SET timezone TO 'UTC' AS $function$
  select coalesce(jsonb_agg(r order by r.bucket, r.users desc, r.tokens desc, r.model_id), '[]'::jsonb)
  from public.get_public_unique_user_timeseries(p_time_range, p_bucket_size, p_top_n) r;
$function$;

REVOKE ALL ON FUNCTION public.get_public_unique_user_timeseries_json(text, text, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.get_public_unique_user_timeseries_json(text, text, integer) TO service_role;

CREATE OR REPLACE FUNCTION public.get_public_market_share_timeseries (
  p_dimension   text    DEFAULT 'organization'::text,
  p_time_range  text    DEFAULT 'year'::text,
  p_bucket_size text    DEFAULT 'week'::text,
  p_top_n       integer DEFAULT 8
)
  RETURNS TABLE (
    bucket   timestamp with time zone,
    name     text,
    requests bigint,
    tokens   bigint,
    colour   text
  )
  LANGUAGE plpgsql
  STABLE
  SET search_path TO ''
  SET timezone TO 'UTC'
  AS $function$
declare
  v_days integer := case p_time_range
    when '24h' then 1 when 'today' then 1 when 'week' then 7 when '4w' then 28
    when 'month' then 30 when 'year' then 365 end;
  v_dimension text := lower(coalesce(p_dimension, 'provider'));
  v_bucket_size text := p_bucket_size;
  v_hourly boolean := v_bucket_size = 'hour' or p_time_range = '24h';
  v_end timestamptz := date_trunc('hour', now()) + interval '1 hour';
  v_since timestamptz := case when v_hourly and p_time_range <> 'today'
    then v_end - v_days * interval '24 hours' else (current_date - v_days + 1)::timestamptz end;
begin
  if v_days is null or v_bucket_size is null or v_bucket_size not in ('hour', 'day', 'week', 'month')
     or (v_hourly and v_days > 7) then
    raise exception 'Unsupported ranking period or bucket' using errcode = '22023';
  end if;

  return query
  with source_rows as (
    select
      case
        when v_bucket_size = 'hour' then date_trunc('hour', usage.bucket_15m)
        when v_bucket_size = 'day' then date_trunc('day', usage.bucket_15m)
        when v_bucket_size = 'month' then date_trunc('month', usage.bucket_15m)
        else date_trunc('week', usage.bucket_15m)
      end as time_bucket,
      usage.canonical_model_id as model_slug,
      usage.provider,
      usage.requests,
      usage.total_tokens
    from (
with meters as (
  select
    meter.rollup_id,
    -- Decisions have their own ranking; keep their tokens out of market share.
    greatest(coalesce(
      max(meter.quantity) filter (where meter.meter_key = 'total_tokens'),
      sum(meter.quantity) filter (where meter.meter_key in ('input_tokens', 'output_tokens')),
      sum(meter.quantity) filter (where meter.meter_key in ('input_text_tokens', 'output_text_tokens')),
      0
    ) - coalesce(sum(meter.quantity) filter (where meter.meter_key = 'decision_tokens'), 0), 0)::numeric as total_tokens
  from public.v2_public_usage_hourly_meters meter
  join public.reporting_usage_hourly scoped on scoped.rollup_id = meter.rollup_id
  where v_hourly and scoped.bucket_start >= v_since and scoped.bucket_start < v_end
  group by meter.rollup_id
)
select
  usage.bucket_start as bucket_15m,
  usage.model_slug as canonical_model_id,
  route.provider_slug as provider,
  usage.app_id,
  usage.requests,
  usage.successful_requests as success_requests,
  coalesce(meters.total_tokens, 0) as total_tokens,
  usage.cost_nanos::bigint as total_cost_nanos,
  usage.latency_sum_ms,
  usage.latency_count as latency_samples,
  usage.throughput_sum,
  usage.throughput_count as throughput_samples,
  usage.generation_sum_ms,
  usage.generation_count as generation_samples
from public.reporting_usage_hourly usage
join public.v2_model_provider_routes route
  on route.provider_model_id = usage.provider_model_id
  and coalesce(route.is_stealth, false) = false
  and route.routing_enabled = true
  and route.status in ('active', 'degraded')
  and (route.effective_from is null or route.effective_from <= now())
  and (route.effective_to is null or route.effective_to > now())
join public.v2_models model
  on model.model_slug = usage.model_slug
  and model.hidden = false
  and model.status <> 'disabled'
left join meters on meters.rollup_id = usage.rollup_id
) usage
    where v_hourly
      and usage.bucket_15m >= v_since and usage.bucket_15m < v_end

    union all

    select
      case
        when v_bucket_size = 'day' then usage.day_bucket::timestamptz
        when v_bucket_size = 'month' then date_trunc('month', usage.day_bucket::timestamp)::timestamptz
        else date_trunc('week', usage.day_bucket::timestamp)::timestamptz
      end as time_bucket,
      usage.canonical_model_id as model_slug,
      usage.provider,
      usage.requests,
      usage.total_tokens
    from (
with meters as (
  select
    meter.rollup_id,
    -- Decisions have their own ranking; keep their tokens out of market share.
    greatest(coalesce(
      max(meter.quantity) filter (where meter.meter_key = 'total_tokens'),
      sum(meter.quantity) filter (where meter.meter_key in ('input_tokens', 'output_tokens')),
      sum(meter.quantity) filter (where meter.meter_key in ('input_text_tokens', 'output_text_tokens')),
      0
    ) - coalesce(sum(meter.quantity) filter (where meter.meter_key = 'decision_tokens'), 0), 0)::numeric as total_tokens
  from public.v2_public_usage_daily_meters meter
  join public.reporting_usage_daily scoped on scoped.rollup_id = meter.rollup_id
  where not v_hourly and scoped.usage_date >= v_since::date
  group by meter.rollup_id
)
select
  usage.usage_date as day_bucket,
  usage.model_slug as canonical_model_id,
  route.provider_slug as provider,
  usage.app_id,
  usage.requests,
  usage.successful_requests as success_requests,
  coalesce(meters.total_tokens, 0) as total_tokens,
  usage.cost_nanos::bigint as total_cost_nanos,
  usage.latency_sum_ms,
  usage.latency_count as latency_samples,
  usage.throughput_sum,
  usage.throughput_count as throughput_samples,
  usage.generation_sum_ms,
  usage.generation_count as generation_samples
from public.reporting_usage_daily usage
join public.v2_model_provider_routes route
  on route.provider_model_id = usage.provider_model_id
  and coalesce(route.is_stealth, false) = false
  and route.routing_enabled = true
  and route.status in ('active', 'degraded')
  and (route.effective_from is null or route.effective_from <= now())
  and (route.effective_to is null or route.effective_to > now())
join public.v2_models model
  on model.model_slug = usage.model_slug
  and model.hidden = false
  and model.status <> 'disabled'
left join meters on meters.rollup_id = usage.rollup_id
) usage
    where not v_hourly
      and usage.day_bucket between v_since::date and current_date
  ),
  grouped as (
    select
      source.time_bucket,
      case
        when v_dimension = 'organization' then coalesce(nullif(lab.name, ''), nullif(model.lab_slug, ''), 'Unknown')
        else source.provider
      end as group_name,
      sum(source.requests)::bigint as request_count,
      sum(source.total_tokens)::bigint as token_count,
      case
        when v_dimension = 'organization' then max(lab.metadata ->> 'colour')
        else max(provider.metadata ->> 'colour')
      end as group_colour
    from source_rows source
    left join public.v2_models model on model.model_slug = source.model_slug
    left join public.v2_labs lab on lab.lab_slug = model.lab_slug
    left join public.v2_providers provider on provider.provider_slug = source.provider
    where (
      v_dimension = 'organization'
      and model.lab_slug is not null
    ) or (
      v_dimension <> 'organization'
      and source.provider is not null
      and source.provider <> ''
    )
    group by source.time_bucket, group_name
  ),
  top_groups as (
    select grouped.group_name
    from grouped
    group by grouped.group_name
    order by sum(grouped.request_count) desc, grouped.group_name
    limit greatest(coalesce(p_top_n, 8), 1)
  ),
  bucketed as (
    select
      grouped.time_bucket,
      case
        when grouped.group_name in (select top_groups.group_name from top_groups) then grouped.group_name
        else 'Other'
      end as group_name,
      sum(grouped.request_count)::bigint as request_count,
      sum(grouped.token_count)::bigint as token_count,
      max(case
        when grouped.group_name in (select top_groups.group_name from top_groups) then grouped.group_colour
        else null
      end) as group_colour
    from grouped
    group by grouped.time_bucket, group_name
  )
  select
    bucketed.time_bucket as bucket,
    bucketed.group_name as name,
    bucketed.request_count as requests,
    bucketed.token_count as tokens,
    bucketed.group_colour as colour
  from bucketed
  order by bucketed.time_bucket, bucketed.request_count desc;
end;
$function$;

CREATE OR REPLACE FUNCTION public.get_public_market_share_timeseries_json(
  p_dimension text, p_time_range text, p_bucket_size text, p_top_n integer
) RETURNS jsonb LANGUAGE sql STABLE SET search_path TO '' SET timezone TO 'UTC' AS $function$
  select coalesce(jsonb_agg(r order by r.bucket, r.requests desc, r.name), '[]'::jsonb)
  from public.get_public_market_share_timeseries(p_dimension, p_time_range, p_bucket_size, p_top_n) r;
$function$;

REVOKE ALL ON FUNCTION public.get_public_market_share_timeseries_json(text, text, text, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.get_public_market_share_timeseries_json(text, text, text, integer) TO service_role;

CREATE OR REPLACE FUNCTION public.get_public_modality_usage_timeseries (
  p_metric     text,
  p_time_range text    DEFAULT 'year'::text,
  p_top_n      integer DEFAULT 20
)
  RETURNS TABLE (
    bucket   timestamp with time zone,
    model_id text,
    requests bigint,
    tokens   numeric,
    colour   text
  )
  LANGUAGE plpgsql
  STABLE
  SET search_path TO ''
  SET timezone TO 'UTC'
  AS $function$
declare
  v_days integer := case p_time_range
    when 'today' then 1 when 'week' then 7 when '4w' then 28
    when 'month' then 30 when 'year' then 365 end;
begin
  if v_days is null then
    raise exception 'Unsupported ranking period or bucket' using errcode = '22023';
  end if;

  return query
  with daily as (
    select
      (date_trunc('week', d.day_bucket::timestamp) at time zone 'UTC') as time_bucket,
      d.model_id,
      sum(d.requests)::bigint as req_count,
      sum(
        case p_metric
          -- Decisions have their own ranking; keep them out of text volume.
          when 'text_tokens' then greatest(d.input_text_tokens + d.output_text_tokens - d.decision_tokens, 0)
          when 'decision_tokens' then d.decision_tokens
          when 'image_inputs' then d.image_inputs
          when 'image_outputs' then d.image_outputs
          when 'audio_tokens' then d.input_audio_tokens + d.output_audio_tokens
          when 'audio_seconds' then d.audio_seconds
          when 'speech_seconds' then d.speech_seconds
          when 'transcription_seconds' then d.transcription_seconds
          when 'video_tokens' then d.input_video_tokens + d.output_video_tokens
          when 'video_seconds' then d.video_seconds
          when 'cached_tokens' then d.cached_read_tokens + d.cached_write_tokens
          when 'embedding_tokens' then d.embedding_tokens
          when 'rerank_quad_tokens' then d.rerank_quad_tokens
          else 0
        end
      )::numeric as metric_value
    from public.v2_rpc_gateway_model_usage_daily d
    where d.day_bucket between current_date - v_days + 1 and current_date
    group by 1, 2
  ),
  ranked_daily as (
    select
      d.*,
      row_number() over (
        partition by d.time_bucket
        order by d.metric_value desc, d.req_count desc, d.model_id
      ) as bucket_rank
    from daily d
    where lower(d.model_id) not in ('unknown', 'other')
      and d.metric_value > 0
  ),
  bucketed as (
    select
      d.time_bucket,
      case
        when rd.bucket_rank <= greatest(1, least(coalesce(p_top_n, 20), 100)) then d.model_id
        else 'Other'
      end as model_group,
      sum(d.req_count)::bigint as req_count,
      sum(d.metric_value)::numeric as metric_value
    from daily d
    left join ranked_daily rd
      on rd.time_bucket = d.time_bucket
      and rd.model_id = d.model_id
    where d.metric_value > 0
      and lower(d.model_id) <> 'unknown'
    group by d.time_bucket, model_group
  )
  select
    b.time_bucket as bucket,
    b.model_group as model_id,
    b.req_count as requests,
    b.metric_value as tokens,
    case
      when b.model_group = 'Other' then null
      else org.colour
    end as colour
  from bucketed b
  left join public.v2_models dm on dm.model_slug = b.model_group
  left join public.v2_labs org on dm.lab_slug = org.lab_slug
  order by b.time_bucket, b.metric_value desc;
end;
$function$;

CREATE OR REPLACE FUNCTION public.get_public_modality_usage_timeseries_json(
  p_metric text, p_time_range text, p_top_n integer
) RETURNS jsonb LANGUAGE sql STABLE SET search_path TO '' SET timezone TO 'UTC' AS $function$
  select coalesce(jsonb_agg(r order by r.bucket, r.tokens desc, r.model_id), '[]'::jsonb)
  from public.get_public_modality_usage_timeseries(p_metric, p_time_range, p_top_n) r;
$function$;

REVOKE ALL ON FUNCTION public.get_public_modality_usage_timeseries_json(text, text, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.get_public_modality_usage_timeseries_json(text, text, integer) TO service_role;

NOTIFY pgrst, 'reload schema';
