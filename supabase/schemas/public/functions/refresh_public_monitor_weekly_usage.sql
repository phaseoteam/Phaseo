CREATE OR REPLACE FUNCTION public.refresh_public_monitor_weekly_usage()
  RETURNS void
  LANGUAGE plpgsql
  SECURITY DEFINER
  SET search_path TO ''
  AS $function$
declare
  changed boolean;
begin
  -- Serialize manual and scheduled refreshes. Recompute the exact sliding window,
  -- including late arrivals, corrections and groups whose last request aged out.
  perform pg_advisory_xact_lock(hashtextextended('public_monitor_weekly_usage', 0));
  with weekly_request_groups as materialized (
    -- Resolve model aliases once per group, rather than once per request.
    -- Keep sums and counts separate so combining aliases preserves averages.
    select
      gr.canonical_model_id,
      gr.model_id,
      gr.provider,
      sum(public.gateway_usage_total_tokens(gr.usage)) as total_tokens,
      sum(gr.throughput::numeric) as throughput_sum,
      count(gr.throughput) as throughput_count,
      sum(gr.latency_ms::numeric) as latency_sum,
      count(gr.latency_ms) as latency_count
    from private.v2_rpc_gateway_requests_compat gr
    where gr.created_at >= now() - interval '7 days'
    group by gr.canonical_model_id, gr.model_id, gr.provider
  ),
  normalized_weekly_requests as (
    select
      coalesce(
        nullif(gr.canonical_model_id, ''),
        public.resolve_public_model_id(gr.model_id, gr.provider),
        nullif(gr.model_id, '')
      ) as canonical_model_id,
      coalesce(nullif(gr.provider, ''), 'unknown') as provider_id,
      gr.total_tokens,
      gr.throughput_sum,
      gr.throughput_count,
      gr.latency_sum,
      gr.latency_count
    from weekly_request_groups gr
  ), totals(model_id, provider_id, total_tokens, throughput_sum, throughput_count,
            latency_sum, latency_count) as materialized (
    select
      r.canonical_model_id,
      r.provider_id,
      sum(r.total_tokens),
      sum(r.throughput_sum),
      sum(r.throughput_count),
      sum(r.latency_sum),
      sum(r.latency_count)
    from normalized_weekly_requests r
    where r.canonical_model_id is not null
    group by r.canonical_model_id, r.provider_id
  ), written as (
    insert into public.public_monitor_weekly_usage
      (model_id, provider_id, total_tokens, throughput_sum, throughput_count,
       latency_sum, latency_count, refreshed_at)
    select t.*, now() from totals t
    left join public.public_monitor_weekly_usage old using (model_id, provider_id)
    where old.model_id is null or
      (old.total_tokens, old.throughput_sum, old.throughput_count, old.latency_sum, old.latency_count)
      is distinct from (t.total_tokens, t.throughput_sum, t.throughput_count, t.latency_sum, t.latency_count)
    on conflict (model_id, provider_id) do update set
      total_tokens = excluded.total_tokens, throughput_sum = excluded.throughput_sum,
      throughput_count = excluded.throughput_count, latency_sum = excluded.latency_sum,
      latency_count = excluded.latency_count, refreshed_at = excluded.refreshed_at
    returning 1
  ), expired as (
    delete from public.public_monitor_weekly_usage u
    where not exists (select 1 from totals t where t.model_id = u.model_id and t.provider_id = u.provider_id)
    returning 1
  )
  select exists(select from written) or exists(select from expired) into changed;
  if changed then
    perform private.bump_website_revision('monitor_usage', '');
  end if;
end;
$function$;

GRANT EXECUTE ON FUNCTION "public"."refresh_public_monitor_weekly_usage"() TO "service_role";

COMMENT ON FUNCTION "public"."refresh_public_monitor_weekly_usage"() IS 'Updates changed rows in the rolling seven-day monitor usage snapshot from raw gateway requests. Runs from cron so public catalogue reads avoid the raw scan.';

REVOKE ALL ON FUNCTION "public"."refresh_public_monitor_weekly_usage"() FROM "postgres";

GRANT EXECUTE ON FUNCTION "public"."refresh_public_monitor_weekly_usage"() TO "postgres";

REVOKE ALL ON FUNCTION "public"."refresh_public_monitor_weekly_usage"() FROM PUBLIC, "anon", "authenticated";
