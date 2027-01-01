CREATE OR REPLACE FUNCTION public.get_public_usage_timeseries (
  p_time_range  text    DEFAULT 'week'::text,
  p_bucket_size text    DEFAULT 'hour'::text,
  p_top_n       integer DEFAULT 10
)
  RETURNS TABLE (
    bucket   timestamp with time zone,
    model_id text,
    requests bigint,
    tokens   bigint,
    colour   text
  )
  LANGUAGE plpgsql
  STABLE
  SET search_path TO ''
  SET timezone TO 'UTC'
  AS $function$
#variable_conflict use_column
declare
  v_today date := current_date;
  v_end timestamptz := date_trunc('hour', now()) + interval '1 hour';
  v_days integer := case p_time_range
    when 'today' then 1 when '24h' then 1 when 'week' then 7
    when '4w' then 28 when 'month' then 30 when 'year' then 365 end;
  v_hourly boolean := p_bucket_size = 'hour' or p_time_range = '24h';
begin
  if v_days is null or p_bucket_size is null
     or p_bucket_size not in ('hour', 'day', 'week', 'month')
     or (v_hourly and v_days > 7) then
    raise exception 'Unsupported usage period or bucket' using errcode = '22023';
  end if;

  -- Include the current partial bucket. Rolling 24h needs hourly data
  -- even when grouped by UTC date. bucket_15m is the hourly view's legacy alias.
  return query
  with source as (
    select h.bucket_15m as ts, h.canonical_model_id as model_id, h.requests, h.total_tokens
    from public.v2_web_public_usage_hourly h
    where v_hourly
      and h.bucket_15m >= case when p_time_range = 'today' then v_today::timestamptz
                               else v_end - v_days * interval '24 hours' end
      and h.bucket_15m < v_end
    union all
    select d.day_bucket::timestamptz, d.model_id, d.requests, d.total_tokens
    from public.v2_rpc_gateway_model_usage_daily d
    where not v_hourly and d.day_bucket >= v_today + 1 - v_days
      and d.day_bucket < v_today + 1
  ),
  base as (
    select date_trunc(p_bucket_size, s.ts) as time_bucket, s.model_id,
      sum(s.requests)::bigint as req_count, sum(s.total_tokens)::bigint as tok_count
    from source s
    group by 1, 2
  ),
  ranked_base as (
    select
      b.*,
      row_number() over (
        partition by b.time_bucket
        order by b.tok_count desc, b.req_count desc, b.model_id
      ) as bucket_rank
    from base b
    where lower(b.model_id) not in ('unknown', 'other')
      and b.tok_count > 0
  ),
  bucketed as (
    select
      b.time_bucket,
      case
        when rb.bucket_rank <= least(greatest(p_top_n, 1), 100) then b.model_id
        else 'Other'
      end as model_group,
      sum(b.req_count)::bigint as req_count,
      sum(b.tok_count)::bigint as tok_count
    from base b
    left join ranked_base rb
      on rb.time_bucket = b.time_bucket
      and rb.model_id = b.model_id
    where lower(b.model_id) <> 'unknown'
      and b.tok_count > 0
    group by b.time_bucket, model_group
  )
  select
    b.time_bucket as bucket,
    b.model_group as model_id,
    b.req_count as requests,
    b.tok_count as tokens,
    case
      when b.model_group = 'Other' then null
      else org.colour
    end as colour
  from bucketed b
  left join private.v2_rpc_models_compat dm on dm.model_id = b.model_group
  left join private.v2_rpc_labs_compat org on dm.organisation_id = org.organisation_id
  where b.tok_count > 0
  order by b.time_bucket, b.tok_count desc, b.model_group;
end;
$function$;

-- Dense hourly charts exceed PostgREST's set-returning row cap.
CREATE OR REPLACE FUNCTION public.get_public_usage_timeseries_json(
  p_time_range text, p_bucket_size text, p_top_n integer
) RETURNS jsonb LANGUAGE sql STABLE SET search_path TO '' SET timezone TO 'UTC' AS $function$
  select coalesce(jsonb_agg(r order by r.bucket, r.tokens desc, r.model_id), '[]'::jsonb)
  from public.get_public_usage_timeseries(p_time_range, p_bucket_size, p_top_n) r;
$function$;

REVOKE ALL ON FUNCTION public.get_public_usage_timeseries_json(text, text, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.get_public_usage_timeseries_json(text, text, integer) TO service_role;
