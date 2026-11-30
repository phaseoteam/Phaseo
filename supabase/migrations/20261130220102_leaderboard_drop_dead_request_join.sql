-- Drop the gateway_requests join from the public user leaderboard and the daily user rollup.
-- Both read api_model_id, pricing_plan and is_free_variant from the request log only to pass them to
-- public_leaderboard_model_id, but the gateway never writes those columns: none of the 98,977
-- successful requests in the last 75 days has any of them set. Passing null gives the same model
-- ids without the join, which cost about 2 s per users leaderboard (1,467 random reads of the
-- cold October partition).
-- phaseo:allow-destructive-migration reason: the only DELETE is inside the existing body of refresh_public_model_user_usage_daily, which already clears and rebuilds its day window on each run; this migration deletes no rows.
SET LOCAL check_function_bodies = off;

create or replace function public.get_public_period_leaderboard(
  p_metric text default 'text_tokens',
  p_days integer default 7,
  p_as_of timestamptz default now()
)
returns table (model_id text, current numeric, previous numeric)
language plpgsql stable security invoker set search_path = ''
as $$
begin
  if p_days is null or p_days not in (1, 7, 30) or p_as_of is null
    or p_metric is null or p_metric not in (
      'text_tokens', 'image_inputs', 'image_outputs', 'audio_tokens', 'audio_seconds',
      'speech_seconds', 'transcription_seconds', 'video_tokens', 'video_seconds',
      'cached_tokens', 'embedding_tokens', 'rerank_quad_tokens', 'decision_tokens', 'tool_calls', 'users'
    ) then
    raise exception 'Invalid ranking metric or period';
  end if;

  return query
  with periods as (
    select true as is_current, p_as_of - p_days * interval '24 hours' as start_at, p_as_of as end_at
    union all
    select false, p_as_of - 2 * p_days * interval '24 hours', p_as_of - p_days * interval '24 hours'
  ), windows as (
    select p.*,
      (p.start_at at time zone 'UTC')::date + case
        when (p.start_at at time zone 'UTC')::time = time '00:00' then 0 else 1 end as full_from,
      (p.end_at at time zone 'UTC')::date as full_to
    from periods p
  ), edges as materialized (
    select w.is_current, w.start_at, least(w.full_from::timestamp at time zone 'UTC', w.end_at) as end_at
    from windows w where w.start_at < (w.full_from::timestamp at time zone 'UTC')
    union all
    select w.is_current, greatest(w.full_to::timestamp at time zone 'UTC', w.start_at), w.end_at
    from windows w where (w.full_to::timestamp at time zone 'UTC') < w.end_at
  ), quantities as (
    select w.is_current, u.model_id, case when p_metric = 'tool_calls' then u.tool_call_count::numeric
      else public.public_ranking_metric_value(p_metric, u.meters) end as value
    from windows w
    cross join lateral public.get_public_ranking_usage_window(w.start_at, w.end_at) u
    where p_metric <> 'users'
  ), actors as (
    select w.is_current, d.model_id, d.actor_hash
    from windows w
    join public.reporting_model_user_usage_daily d on d.day_bucket >= w.full_from and d.day_bucket < w.full_to
    where p_metric = 'users'
    union all
    -- Match the actor identity and model normalization used by the daily user rollup. The gateway
    -- never writes gateway_requests.api_model_id, pricing_plan or is_free_variant, so they are
    -- passed as null rather than read through a join on the request log's cold partitions.
    select e.is_current,
      public.public_leaderboard_model_id(
        coalesce(fact.routed_model_slug, fact.requested_model_slug),
        coalesce(fact.routed_model_slug, fact.requested_model_slug, fact.requested_model_input),
        fact.requested_model_input, fact.routed_model_slug, null,
        route.provider_slug, null, null),
      md5('public-model-user:' || coalesce(
        nullif(fact.safe_metadata->>'oauth_user_id', '')::uuid::text,
        nullif(fact.end_user_id, ''), fact.workspace_id::text, fact.key_id::text
      ))
    from edges e
    join public.reporting_request_facts fact on fact.occurred_at >= e.start_at and fact.occurred_at < e.end_at
    left join public.v2_model_provider_routes route on route.provider_model_id = fact.provider_model_id
    where p_metric = 'users' and fact.success is true
  ), totals as (
    select q.model_id, coalesce(sum(q.value) filter (where q.is_current), 0) as current,
      coalesce(sum(q.value) filter (where not q.is_current), 0) as previous
    from quantities q group by q.model_id
    union all
    select a.model_id, count(distinct a.actor_hash) filter (where a.is_current)::numeric,
      count(distinct a.actor_hash) filter (where not a.is_current)::numeric
    from actors a group by a.model_id
  )
  select t.model_id, t.current, t.previous
  from totals t
  join public.v2_models m on m.model_slug = t.model_id and m.hidden = false and m.status <> 'disabled'
  where lower(t.model_id) not in ('unknown', 'other') and (t.current > 0 or t.previous > 0)
  order by t.current desc, t.model_id
  limit 500;
end;
$$;
revoke all on function public.get_public_period_leaderboard(text, integer, timestamptz) from public;
grant execute on function public.get_public_period_leaderboard(text, integer, timestamptz) to service_role;

CREATE OR REPLACE FUNCTION public.refresh_public_model_user_usage_daily (
  p_since timestamp with time zone DEFAULT (now() - '2 days'::interval),
  p_until timestamp with time zone DEFAULT now()
)
  RETURNS void
  LANGUAGE plpgsql
  SECURITY DEFINER
  SET search_path TO ''
  AS $function$
declare
  v_since date := (p_since at time zone 'utc')::date;
  v_until date := ((p_until - interval '1 microsecond') at time zone 'utc')::date;
begin
  delete from public.public_model_user_usage_daily
  where day_bucket >= v_since and day_bucket <= v_until;
  insert into public.public_model_user_usage_daily
    (day_bucket, model_id, provider_id, actor_hash, requests, tokens, refreshed_at)
  with normalized as (
    select (fact.occurred_at at time zone 'utc')::date as day_bucket,
      -- The gateway never writes gateway_requests.api_model_id, pricing_plan or is_free_variant,
      -- so they are passed as null rather than read through a join on the request log.
      public.public_leaderboard_model_id(
        coalesce(fact.routed_model_slug, fact.requested_model_slug),
        coalesce(fact.routed_model_slug, fact.requested_model_slug, fact.requested_model_input),
        fact.requested_model_input, fact.routed_model_slug, null,
        route.provider_slug, null, null
      ) as model_id,
      coalesce(nullif(route.provider_slug, ''), 'unknown') as provider_id,
      coalesce(
        nullif(fact.safe_metadata->>'oauth_user_id', '')::uuid::text,
        nullif(fact.end_user_id, ''), fact.workspace_id::text, fact.key_id::text
      ) as actor_key,
      public.gateway_usage_nonnegative_bigint(coalesce(
        public.gateway_usage_total_tokens(usage.payload), usage.total_tokens, 0
      )) as total_tokens
    from public.reporting_request_facts fact
    left join public.v2_model_provider_routes route on route.provider_model_id = fact.provider_model_id
    left join lateral (
      select jsonb_object_agg(meter_key, quantity) as payload,
        sum(quantity) filter (where meter_key in ('input_tokens','output_tokens')) as total_tokens
      from (
        select meter.meter_key, sum(meter.quantity) as quantity
        from public.v2_request_usage meter
        where meter.request_event_id = fact.request_event_id
        group by meter.meter_key
      ) meters
    ) usage on true
    where fact.occurred_at >= (v_since::timestamp at time zone 'utc')
      and fact.occurred_at < p_until and fact.success is true
  )
  select day_bucket, model_id, provider_id, md5('public-model-user:' || actor_key),
    count(*)::bigint, sum(total_tokens)::bigint, now()
  from normalized
  where actor_key is not null and model_id is not null and model_id <> ''
    and lower(model_id) not in ('unknown', 'other')
  group by day_bucket, model_id, provider_id, md5('public-model-user:' || actor_key);
end;
$function$;

GRANT EXECUTE ON FUNCTION "public"."refresh_public_model_user_usage_daily"(timestamp WITH time zone, timestamp WITH time zone) TO "service_role";

REVOKE ALL ON FUNCTION "public"."refresh_public_model_user_usage_daily"(timestamp WITH time zone, timestamp WITH time zone) FROM "postgres";

GRANT EXECUTE ON FUNCTION "public"."refresh_public_model_user_usage_daily"(timestamp WITH time zone, timestamp WITH time zone) TO "postgres";

REVOKE ALL ON FUNCTION "public"."refresh_public_model_user_usage_daily"(timestamp WITH time zone, timestamp WITH time zone) FROM PUBLIC, "anon", "authenticated";
