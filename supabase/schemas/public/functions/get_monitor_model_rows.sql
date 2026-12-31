CREATE OR REPLACE FUNCTION public.get_monitor_model_rows (
  p_include_hidden boolean DEFAULT false
)
  RETURNS TABLE (
    model_id                     text,
    model_name                   text,
    model_release_date           date,
    model_retirement_date        date,
    model_status                 text,
    model_input_types            text,
    model_output_types           text,
    organisation_id              text,
    organisation_name            text,
    hidden                       boolean,
    provider_api_model_id        text,
    provider_id                  text,
    api_model_id                 text,
    provider_model_slug          text,
    is_active_gateway            boolean,
    input_modalities             text[],
    output_modalities            text[],
    quantization_scheme          text,
    context_length               integer,
    provider_max_output_tokens   integer,
    effective_from               timestamp with time zone,
    effective_to                 timestamp with time zone,
    capability_id                text,
    capability_params            jsonb,
    capability_status            text,
    capability_max_input_tokens  integer,
    capability_max_output_tokens integer,
    api_provider_name            text,
    provider_link                text,
    input_price                  numeric,
    output_price                 numeric,
    standard_input_price         numeric,
    standard_output_price        numeric,
    standard_input_price_label   text,
    standard_input_price_unit    text,
    standard_output_price_label  text,
    standard_output_price_unit   text,
    from_price                   numeric,
    from_price_unit              text,
    pricing_tier                 text,
    is_free_variant              boolean,
    weekly_tokens_model          bigint,
    weekly_tokens_model_provider bigint,
    weekly_throughput_model      numeric,
    weekly_latency_model         numeric
  )
  LANGUAGE sql
  STABLE
  SET search_path TO 'public', 'pg_temp'
  AS $function$
  with weekly_model_usage as (
    -- The raw seven-day scan runs in refresh_public_monitor_weekly_usage().
    select
      u.model_id,
      sum(u.total_tokens)::bigint as weekly_tokens_model,
      round(sum(u.throughput_sum) / nullif(sum(u.throughput_count), 0), 2) as weekly_throughput_model,
      round(sum(u.latency_sum) / nullif(sum(u.latency_count), 0), 0) as weekly_latency_model
    from public.public_monitor_weekly_usage u
    group by u.model_id
  ),
  weekly_model_provider_usage as (
    select
      u.model_id,
      u.provider_id,
      u.total_tokens::bigint as weekly_tokens_model_provider
    from public.public_monitor_weekly_usage u
    where u.provider_id <> 'unknown'
  )
  select
    pm.*,
    wmu.weekly_tokens_model,
    wmpu.weekly_tokens_model_provider,
    wmu.weekly_throughput_model,
    wmu.weekly_latency_model
  from private.monitor_catalogue pm
  left join weekly_model_usage wmu
    on wmu.model_id = pm.model_id
  left join weekly_model_provider_usage wmpu
    on wmpu.model_id = pm.model_id
   and wmpu.provider_id = pm.provider_id
  where (p_include_hidden or not pm.hidden)
  order by pm.provider_api_model_id asc, pm.capability_id asc;
$function$;

GRANT EXECUTE ON FUNCTION "public"."get_monitor_model_rows"(boolean) TO "service_role";

COMMENT ON FUNCTION "public"."get_monitor_model_rows"(boolean) IS 'Returns provider-capability monitor rows with joined model/provider/pricing metadata and the rolling 7d gateway usage snapshot from public_monitor_weekly_usage.';

REVOKE ALL ON FUNCTION "public"."get_monitor_model_rows"(boolean) FROM "postgres";

GRANT EXECUTE ON FUNCTION "public"."get_monitor_model_rows"(boolean) TO "postgres";

REVOKE ALL ON FUNCTION "public"."get_monitor_model_rows"(boolean) FROM PUBLIC, "anon", "authenticated";
