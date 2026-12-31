-- phaseo:allow-destructive-migration reason: The scheduled refresh deletes only derived usage groups absent from the rolling seven-day window. The migration itself deletes no rows.
-- Let the planner push visibility and column selection below the pricing join.
CREATE VIEW private.monitor_catalogue WITH (security_invoker=true) AS
  with active_pricing_rules as (
    select
      pr.model_key,
      coalesce(nullif(lower(pr.pricing_plan), ''), 'standard') as pricing_plan,
      case
        when lower(coalesce(pr.meter, '')) like '%token%'
          or lower(coalesce(pr.unit, '')) in ('token', 'tokens')
          then pr.price_per_unit * (1000000 / nullif(pr.unit_size, 0))
        when lower(coalesce(pr.unit, '')) in ('minute', 'minutes', 'min', 'mins', 'm')
          then pr.price_per_unit / nullif(pr.unit_size, 0) / 60
        when lower(coalesce(pr.unit, '')) in ('hour', 'hours', 'hr', 'hrs', 'h')
          then pr.price_per_unit / nullif(pr.unit_size, 0) / 3600
        else pr.price_per_unit / nullif(pr.unit_size, 0)
      end as display_price,
      case
        when lower(coalesce(pr.meter, '')) like '%token%'
          or lower(coalesce(pr.unit, '')) in ('token', 'tokens')
          then '1M tokens'
        when lower(coalesce(pr.unit, '')) in ('minute', 'minutes', 'min', 'mins', 'm')
          then 'second'
        when lower(coalesce(pr.unit, '')) in ('hour', 'hours', 'hr', 'hrs', 'h')
          then 'second'
        when lower(coalesce(pr.unit, '')) in ('second', 'seconds', 'sec', 'secs', 's')
          then 'second'
        when lower(coalesce(pr.unit, '')) in ('image', 'images')
          then 'image'
        when lower(coalesce(pr.unit, '')) in ('video', 'videos')
          then 'video'
        when lower(coalesce(pr.unit, '')) in ('character', 'characters', 'char', 'chars')
          then 'character'
        else nullif(lower(coalesce(pr.unit, '')), '')
      end as display_unit,
      case
        when lower(coalesce(pr.meter, '')) in ('input_text_tokens', 'input_tokens') then 'input'
        when lower(coalesce(pr.meter, '')) = 'input_audio_tokens' then 'input'
        when lower(coalesce(pr.meter, '')) = 'input_image_tokens' then 'input'
        when lower(coalesce(pr.meter, '')) = 'input_video_tokens' then 'input'
        when lower(coalesce(pr.meter, '')) in ('output_text_tokens', 'output_tokens') then 'output'
        when lower(coalesce(pr.meter, '')) = 'output_audio_tokens' then 'output'
        when lower(coalesce(pr.meter, '')) = 'output_image_tokens' then 'output'
        when lower(coalesce(pr.meter, '')) = 'output_video_tokens' then 'output'
        else null
      end as standard_side,
      case
        when lower(coalesce(pr.meter, '')) in ('input_text_tokens', 'input_tokens') then 'Text Input'
        when lower(coalesce(pr.meter, '')) = 'input_audio_tokens' then 'Audio Input'
        when lower(coalesce(pr.meter, '')) = 'input_image_tokens' then 'Image Input'
        when lower(coalesce(pr.meter, '')) = 'input_video_tokens' then 'Video Input'
        when lower(coalesce(pr.meter, '')) in ('output_text_tokens', 'output_tokens') then 'Text Output'
        when lower(coalesce(pr.meter, '')) = 'output_audio_tokens' then 'Audio Output'
        when lower(coalesce(pr.meter, '')) = 'output_image_tokens' then 'Image Output'
        when lower(coalesce(pr.meter, '')) = 'output_video_tokens' then 'Video Output'
        else null
      end as standard_label,
      case
        when lower(coalesce(pr.meter, '')) in ('input_text_tokens', 'input_tokens', 'output_text_tokens', 'output_tokens') then 0
        when lower(coalesce(pr.meter, '')) in ('input_audio_tokens', 'output_audio_tokens') then 1
        when lower(coalesce(pr.meter, '')) in ('input_image_tokens', 'output_image_tokens') then 2
        when lower(coalesce(pr.meter, '')) in ('input_video_tokens', 'output_video_tokens') then 3
        else 99
      end as standard_priority
    from private.v2_rpc_pricing_compat pr
    where (pr.effective_from is null or pr.effective_from <= now())
      and (pr.effective_to is null or now() < pr.effective_to)
  ),
  provider_rows as (
    select
      pm.*,
      coalesce(
        nullif(btrim(pm.model_id), ''),
        public.resolve_public_model_id(nullif(btrim(pm.api_model_id), ''), pm.provider_id),
        nullif(btrim(pm.api_model_id), '')
      ) as canonical_model_id
    from private.v2_rpc_routes_compat pm
    where pm.api_model_id is not null
      and btrim(pm.api_model_id) <> ''
  ),
  ranked_standard_rules as (
    select
      apr.model_key,
      apr.standard_side,
      apr.standard_label,
      apr.display_unit,
      apr.display_price,
      row_number() over (
        partition by apr.model_key, apr.standard_side
        order by apr.standard_priority asc, apr.display_price asc nulls last, apr.standard_label asc
      ) as row_num
    from active_pricing_rules apr
    where apr.pricing_plan = 'standard'
      and apr.standard_side is not null
      and apr.display_price is not null
      and apr.display_unit is not null
  ),
  standard_price_choices as (
    select
      rsr.model_key,
      max(case when rsr.standard_side = 'input' and rsr.row_num = 1 then rsr.display_price end) as standard_input_price,
      max(case when rsr.standard_side = 'output' and rsr.row_num = 1 then rsr.display_price end) as standard_output_price,
      max(case when rsr.standard_side = 'input' and rsr.row_num = 1 then rsr.standard_label end) as standard_input_price_label,
      max(case when rsr.standard_side = 'input' and rsr.row_num = 1 then rsr.display_unit end) as standard_input_price_unit,
      max(case when rsr.standard_side = 'output' and rsr.row_num = 1 then rsr.standard_label end) as standard_output_price_label,
      max(case when rsr.standard_side = 'output' and rsr.row_num = 1 then rsr.display_unit end) as standard_output_price_unit
    from ranked_standard_rules rsr
    group by rsr.model_key
  ),
  pricing_summary as (
    select
      apr.model_key,
      min(apr.display_price) filter (
        where apr.pricing_plan = 'standard'
          and apr.standard_priority = 0 and apr.standard_side = 'input'
      ) as input_price,
      min(apr.display_price) filter (
        where apr.pricing_plan = 'standard'
          and apr.standard_priority = 0 and apr.standard_side = 'output'
      ) as output_price,
      case
        when min(apr.display_unit) filter (where apr.display_price is not null)
           = max(apr.display_unit) filter (where apr.display_price is not null)
          then min(apr.display_price) filter (
            where apr.display_price is not null
              and apr.display_unit is not null
          )
        else null
      end as from_price,
      case
        when min(apr.display_unit) filter (where apr.display_price is not null)
           = max(apr.display_unit) filter (where apr.display_price is not null)
          then min(apr.display_unit) filter (
            where apr.display_price is not null
              and apr.display_unit is not null
          )
        else null
      end as from_price_unit,
      case
        when apr.model_key like '%:free:%' then 'free'
        when bool_or(apr.pricing_plan = 'standard') then 'standard'
        else min(apr.pricing_plan)
      end as pricing_tier
    from active_pricing_rules apr
    group by apr.model_key
  )
  select
    pm.canonical_model_id as model_id,
    dm.name as model_name,
    dm.release_date::date as model_release_date,
    dm.retirement_date::date as model_retirement_date,
    dm.status as model_status,
    dm.input_types as model_input_types,
    dm.output_types as model_output_types,
    dm.organisation_id,
    org.name as organisation_name,
    coalesce(dm.hidden, false) as hidden,
    pm.provider_api_model_id,
    pm.provider_id,
    pm.api_model_id,
    pm.provider_model_slug,
    pm.is_active_gateway,
    pm.input_modalities,
    pm.output_modalities,
    pm.quantization_scheme,
    pm.context_length,
    pm.max_output_tokens as provider_max_output_tokens,
    pm.effective_from,
    pm.effective_to,
    cap.capability_id,
    cap.params as capability_params,
    cap.status as capability_status,
    cap.max_input_tokens as capability_max_input_tokens,
    cap.max_output_tokens as capability_max_output_tokens,
    provider.api_provider_name,
    provider.link as provider_link,
    ps.input_price,
    ps.output_price,
    spc.standard_input_price,
    spc.standard_output_price,
    spc.standard_input_price_label,
    spc.standard_input_price_unit,
    spc.standard_output_price_label,
    spc.standard_output_price_unit,
    ps.from_price,
    ps.from_price_unit,
    coalesce(ps.pricing_tier, case when pm.api_model_id like '%:free%' then 'free' else 'standard' end) as pricing_tier,
    (pm.api_model_id like '%:free%') as is_free_variant
  from provider_rows pm
  join private.v2_rpc_capabilities_compat cap
    on cap.provider_api_model_id = pm.provider_api_model_id
  left join private.v2_rpc_models_compat dm
    on dm.model_id = pm.canonical_model_id
  left join private.v2_rpc_labs_compat org
    on org.organisation_id = dm.organisation_id
  left join private.v2_rpc_providers_compat provider
    on provider.api_provider_id = pm.provider_id
  left join pricing_summary ps
    on ps.model_key = pm.provider_id || ':' || pm.api_model_id || ':' || cap.capability_id
  left join standard_price_choices spc on spc.model_key = ps.model_key;

REVOKE ALL ON private.monitor_catalogue FROM PUBLIC, anon, authenticated;
GRANT SELECT ON private.monitor_catalogue TO service_role;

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

CREATE OR REPLACE FUNCTION public.get_public_models_page_payload (
  p_region          text DEFAULT NULL::text,
  p_service_tier    text DEFAULT NULL::text,
  p_organisation_id text DEFAULT NULL::text
)
  RETURNS jsonb
  LANGUAGE sql
  STABLE
  SET search_path TO 'public'
  AS $function$
  -- The unfiltered payload comes from the snapshot private.refresh_public_models_page_snapshot
  -- keeps current (about 1 s to build); an organisation filter keeps the snapshot's order.
  -- Region and service tier filters, and an expired or missing snapshot, build it live. So does a
  -- snapshot built before the latest write to a table the page reads: callers cache the result
  -- under the catalogue revision that write produced, so it must never be pre-write data.
  select coalesce(
    (
      select case when p_organisation_id is null then snapshot.payload else
        jsonb_path_query_array(snapshot.payload, '$[*] ? (@.organisation_id == $org)',
          jsonb_build_object('org', p_organisation_id))
      end
      from private.public_models_page_snapshot snapshot
      where p_region is null and p_service_tier is null
        and snapshot.singleton and snapshot.valid_until > now()
        and snapshot.input_signature = private.public_models_page_input_signature()
    ),
    public.get_public_models_page_payload_live(p_region, p_service_tier, p_organisation_id)
  );
$function$;

GRANT EXECUTE ON FUNCTION "public"."get_public_models_page_payload"(text, text, text) TO "service_role";

REVOKE ALL ON FUNCTION "public"."get_public_models_page_payload"(text, text, text) FROM "postgres";

GRANT EXECUTE ON FUNCTION "public"."get_public_models_page_payload"(text, text, text) TO "postgres";

REVOKE ALL ON FUNCTION "public"."get_public_models_page_payload"(text, text, text) FROM PUBLIC, "anon", "authenticated";

-- Keep one-argument callers (including database snapshots) on aggregate revisions.
CREATE OR REPLACE FUNCTION public.get_public_read_revision(p_kind text, p_model_slug text)
RETURNS text LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  topic text := CASE WHEN p_kind = 'monitor_catalogue' THEN 'monitor' ELSE p_kind END;
  boundary timestamptz;
  changes text;
  slug text := nullif(lower(btrim(p_model_slug)), '');
BEGIN
  IF p_kind = 'subscriptions' THEN
    SELECT max(t) INTO boundary FROM (
      SELECT effective_from, effective_to FROM public.v2_subscription_plans
      UNION ALL SELECT effective_from, effective_to FROM public.v2_subscription_plan_offers
      UNION ALL SELECT effective_from, effective_to FROM public.v2_subscription_offer_prices
      UNION ALL SELECT effective_from, effective_to FROM public.v2_subscription_plan_allowances
      UNION ALL SELECT effective_from, effective_to FROM public.v2_subscription_plan_features
      UNION ALL SELECT effective_from, effective_to FROM public.v2_subscription_plan_models
    ) w CROSS JOIN LATERAL (VALUES(w.effective_from),(w.effective_to)) b(t) WHERE t <= now();
  ELSIF p_kind = 'benchmarks' THEN
    boundary := greatest(
      (SELECT max(effective_to) FROM public.v2_benchmark_results WHERE effective_to <= now()),
      (SELECT max(released_at) FROM public.v2_models WHERE released_at <= now())
    );
  ELSIF p_kind = 'pricing' AND slug IS NOT NULL THEN
    -- Only inspect this model's route and SKU windows. Provider policy expiry is shared.
    WITH routes AS MATERIALIZED (
      SELECT provider_model_id, effective_from, effective_to
      FROM public.v2_model_provider_routes WHERE model_slug = slug
    ), windows AS (
      SELECT effective_from, effective_to FROM routes
      UNION ALL
      SELECT s.effective_from, s.effective_to FROM public.v2_pricing_skus s JOIN routes USING (provider_model_id)
    )
    SELECT greatest(max(t), (SELECT max(last_success_at) + interval '24 hours'
      FROM public.provider_catalog_sources WHERE last_success_at <= now() - interval '24 hours'))
    INTO boundary FROM windows w CROSS JOIN LATERAL (VALUES(w.effective_from),(w.effective_to)) b(t)
    WHERE t <= now();
  ELSIF topic IN ('pricing','monitor') THEN
    -- Each max can use a backward index probe. A lateral scan of all price
    -- and route windows here would cost more than the reads this replaces.
    boundary := greatest(
      (SELECT max(effective_from) FROM public.v2_pricing_skus WHERE effective_from <= now()),
      (SELECT max(effective_to) FROM public.v2_pricing_skus WHERE effective_to <= now()),
      (SELECT max(effective_from) FROM public.v2_model_provider_routes WHERE effective_from <= now()),
      (SELECT max(effective_to) FROM public.v2_model_provider_routes WHERE effective_to <= now()),
      (SELECT max(last_success_at) + interval '24 hours' FROM public.provider_catalog_sources
        WHERE last_success_at <= now() - interval '24 hours')
    );
  ELSE
    RAISE EXCEPTION 'unknown public read kind' USING ERRCODE = '22023';
  END IF;
  SELECT string_agg(domain || ':' || scope || ':' || revision, ',' ORDER BY domain, scope)
    INTO changes FROM private.website_revisions
    WHERE (domain = topic AND scope = '')
       OR (topic = 'monitor' AND domain = 'pricing' AND scope = '')
       OR (p_kind = 'pricing' AND domain = 'pricing' AND scope = slug)
       OR ((topic = 'monitor' OR (p_kind = 'pricing' AND slug IS NULL)) AND domain = 'pricing_all' AND scope = '')
       OR (p_kind = 'monitor' AND domain = 'monitor_usage' AND scope = '');
  RETURN md5(concat_ws('|', 'scoped', p_kind, slug, changes,
    extract(epoch FROM boundary), extract(epoch FROM pg_postmaster_start_time())));
END;
$$;
REVOKE ALL ON FUNCTION public.get_public_read_revision(text,text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.get_public_read_revision(text,text) TO service_role;

CREATE OR REPLACE FUNCTION public.get_public_read_revision(p_kind text)
RETURNS text LANGUAGE sql STABLE SECURITY INVOKER SET search_path = ''
AS $$ SELECT public.get_public_read_revision(p_kind, NULL) $$;
REVOKE ALL ON FUNCTION public.get_public_read_revision(text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.get_public_read_revision(text) TO service_role;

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

-- Use POST (VOLATILE) so a waiter can see a concurrent builder's committed
-- result after acquiring the lock. Never reuse stale visibility or pricing.
CREATE OR REPLACE FUNCTION public.get_public_read_snapshot(p_kind text)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  stamp text;
  revision_kind text := CASE WHEN p_kind = 'monitor_compact' THEN 'monitor' ELSE p_kind END;
  catalogue_stamp text;
  catalogue jsonb;
  model_usage jsonb;
  provider_usage jsonb;
  result jsonb;
BEGIN
  IF p_kind IS NULL OR revision_kind NOT IN ('monitor','benchmarks') THEN
    RAISE EXCEPTION 'unknown snapshot' USING ERRCODE = '22023';
  END IF;
  FOR attempt IN 1..2 LOOP
    stamp := public.get_public_read_revision(revision_kind);
    SELECT payload INTO result FROM private.public_read_snapshots
      WHERE kind = p_kind AND revision = stamp AND built_at > now() - interval '15 minutes';
    IF FOUND THEN RETURN result; END IF;
    IF attempt = 1 THEN
      PERFORM pg_advisory_xact_lock(hashtextextended('public_read_snapshot:' || p_kind, 0));
    END IF;
  END LOOP;

  IF p_kind = 'monitor_compact' THEN
    -- The compact lock above also serializes the private catalogue builder.
    catalogue_stamp := public.get_public_read_revision('monitor_catalogue');
    -- Make one flat in-memory copy before indexed access, even on a TOAST hit.
    SELECT payload || '[]'::jsonb INTO catalogue FROM private.public_read_snapshots
      WHERE kind = 'monitor_catalogue' AND revision = catalogue_stamp
        AND built_at > now() - interval '1 hour';
    IF NOT FOUND THEN
      -- External routes can supply a licence even if they aren't displayed.
      -- Sort just the route keys and licence, without prices or parameter JSON.
      WITH licences AS (
        SELECT DISTINCT ON (base) base, nullif(btrim(model.license),'') AS inherited
        FROM private.v2_rpc_routes_compat r
        JOIN private.v2_rpc_capabilities_compat c USING (provider_api_model_id)
        CROSS JOIN LATERAL (SELECT coalesce(nullif(btrim(r.model_id),''),
          public.resolve_public_model_id(nullif(btrim(r.api_model_id),''), r.provider_id),
          nullif(btrim(r.api_model_id),'')) AS id) canonical
        CROSS JOIN LATERAL (SELECT regexp_replace(canonical.id, ':free$', '', 'i') AS base) family
        LEFT JOIN public.v2_models model ON model.model_slug = canonical.id
        WHERE btrim(r.api_model_id) <> '' AND NOT coalesce(model.hidden,false)
          AND lower(coalesce(c.status,'')) <> 'internal_testing'
        ORDER BY base, CASE WHEN lower(btrim(coalesce(model.license,''))) IN
          ('','unknown','n/a','na','-','tbd','none') THEN 1 ELSE 0 END,
          r.provider_api_model_id, c.capability_id
      ), visible AS (
        SELECT row_data.*, regions.regions, route.is_stealth,
          nullif(btrim(model.license),'') AS licence, l.inherited
        FROM private.monitor_catalogue row_data
        LEFT JOIN public.v2_models model ON model.model_slug = row_data.model_id
        LEFT JOIN licences l ON l.base = regexp_replace(row_data.model_id, ':free$', '', 'i')
        LEFT JOIN public.v2_model_provider_routes route ON route.provider_model_id = row_data.provider_api_model_id
        LEFT JOIN public.v2_providers provider ON provider.provider_slug = lower(btrim(row_data.provider_id))
        LEFT JOIN public.get_v2_provider_region_map(NULL) regions ON regions.provider_slug = provider.provider_slug
        WHERE NOT row_data.hidden AND lower(coalesce(row_data.capability_status,'')) <> 'internal_testing'
          AND (provider.status IS DISTINCT FROM 'external' OR route.is_stealth
            OR route.metadata->'external_routing_override' = 'true'::jsonb)
      )
      SELECT coalesce(jsonb_agg(jsonb_strip_nulls(to_jsonb(projected) || jsonb_build_object(
        'model_license', CASE WHEN lower(coalesce(m.licence,'')) IN ('','unknown','n/a','na','-','tbd','none')
          THEN m.inherited ELSE m.licence END,
        'execution_regions', m.regions, 'is_stealth', m.is_stealth,
        'features', array_remove(ARRAY[
          CASE WHEN tokens ~ 'reasoning|thinking' THEN 'reasoning' END,
          CASE WHEN tokens ~ 'structured_output|json_schema' THEN 'structured_outputs' END,
          CASE WHEN tokens ~ 'tool|function_call' THEN 'tools' END,
          CASE WHEN tokens ~ 'web_search|websearch' THEN 'web_search' END
        ], NULL),
        'supported_parameters', CASE
          WHEN jsonb_typeof(m.capability_params->'properties') = 'object'
            THEN ARRAY(SELECT jsonb_object_keys(m.capability_params->'properties'))
          WHEN jsonb_typeof(m.capability_params) = 'object'
            THEN ARRAY(SELECT jsonb_object_keys(m.capability_params -
              ARRAY['type','title','description','default','required','properties']))
          WHEN jsonb_typeof(m.capability_params) = 'array'
            THEN ARRAY(SELECT i::text FROM generate_series(0,jsonb_array_length(m.capability_params)-1) i)
          ELSE ARRAY[]::text[] END
      )) ORDER BY m.provider_api_model_id, m.capability_id), '[]'::jsonb) INTO catalogue
      FROM visible m
      CROSS JOIN LATERAL (SELECT
          m.model_id, m.model_name, m.model_release_date,
          m.model_retirement_date, m.model_input_types, m.model_output_types,
          m.organisation_id, m.organisation_name, m.provider_api_model_id,
          m.provider_id, m.api_model_id, m.provider_model_slug,
          m.is_active_gateway, m.input_modalities, m.output_modalities,
          m.quantization_scheme, m.context_length, m.provider_max_output_tokens,
          m.effective_from, m.capability_id, m.capability_status,
          m.capability_max_input_tokens, m.capability_max_output_tokens, m.api_provider_name,
          m.input_price, m.output_price, m.standard_input_price,
          m.standard_output_price, m.standard_input_price_label, m.standard_input_price_unit,
          m.standard_output_price_label, m.standard_output_price_unit, m.from_price,
          m.from_price_unit, m.pricing_tier, m.is_free_variant
      ) projected
      -- A lateral aggregate evaluates the recursive walk once for all four flags.
      CROSS JOIN LATERAL (
        SELECT regexp_replace(lower(string_agg(token, '|')), '[[:space:]-]+', '_', 'g') AS tokens
        FROM jsonb_path_query(m.capability_params, 'strict $.**') AS nodes(node)
        CROSS JOIN LATERAL (
          SELECT jsonb_object_keys(CASE WHEN jsonb_typeof(node) = 'object' THEN node ELSE '{}'::jsonb END) AS token
          UNION ALL
          SELECT node #>> '{}' WHERE jsonb_typeof(node) = 'string'
        ) AS decoded
      ) decoded_features;
      IF catalogue_stamp = public.get_public_read_revision('monitor_catalogue') THEN
        INSERT INTO private.public_read_snapshots(kind, revision, payload)
          VALUES ('monitor_catalogue', catalogue_stamp, catalogue)
          ON CONFLICT (kind) DO UPDATE SET payload = excluded.payload,
            revision = excluded.revision, built_at = now();
      END IF;
    END IF;

    -- Only the small usage maps change on a normal weekly refresh. Preserve
    -- missing values, zero totals, weighted averages and unknown-provider rules.
    SELECT jsonb_object_agg(model_id, metrics), jsonb_object_agg(model_id, providers)
    INTO model_usage, provider_usage
    FROM (
      SELECT model_id, jsonb_strip_nulls(jsonb_build_object(
        'weekly_tokens_model', sum(total_tokens)::bigint,
        'weekly_throughput_model', round(sum(throughput_sum) / nullif(sum(throughput_count), 0), 2),
        'weekly_latency_model', round(sum(latency_sum) / nullif(sum(latency_count), 0), 0)
      )) AS metrics,
      jsonb_object_agg(provider_id, total_tokens::bigint)
        FILTER (WHERE provider_id <> 'unknown' AND total_tokens IS NOT NULL) AS providers
      FROM public.public_monitor_weekly_usage GROUP BY model_id
    ) totals;

    -- Sort integer offsets only. Expanding the full array into a tuplestore spills.
    SELECT coalesce(jsonb_agg(item || coalesce(model_usage->(item->>'model_id'), '{}'::jsonb)
      || jsonb_strip_nulls(jsonb_build_object('weekly_tokens_model_provider',
        provider_usage->(item->>'model_id')->(item->>'provider_id')))), '[]'::jsonb)
    INTO result FROM (
      SELECT catalogue->i AS item
      FROM generate_series(0, jsonb_array_length(catalogue)-1) i ORDER BY i
    ) ordered_rows;
  ELSIF p_kind = 'monitor' THEN
    SELECT coalesce(jsonb_agg((to_jsonb(m) - ARRAY['hidden','model_status','provider_link','effective_to']) || jsonb_build_object(
      'model_license', nullif(btrim(model.license),''),
      'execution_regions', regions.regions,
      'provider_status', provider.status,
      'is_stealth', coalesce(route.is_stealth, false),
      'external_routing_override', coalesce(route.metadata->'external_routing_override' = 'true'::jsonb, false)
    ) ORDER BY m.provider_api_model_id, m.capability_id), '[]'::jsonb) INTO result
    FROM public.get_monitor_model_rows(false) m
    LEFT JOIN public.v2_models model ON model.model_slug = m.model_id
    LEFT JOIN public.v2_model_provider_routes route ON route.provider_model_id = m.provider_api_model_id
    LEFT JOIN public.v2_providers provider ON provider.provider_slug = lower(btrim(m.provider_id))
    LEFT JOIN public.get_v2_provider_region_map(NULL) regions ON regions.provider_slug = provider.provider_slug
    WHERE lower(coalesce(m.capability_status,'')) <> 'internal_testing';
  ELSE
    SELECT coalesce(jsonb_agg(d ORDER BY d.benchmark_id), '[]'::jsonb) INTO result
    FROM public.get_benchmark_directory() d;
  END IF;
  IF stamp IS DISTINCT FROM public.get_public_read_revision(revision_kind) THEN
    -- A dependency changed during the build. Serve this caller only,
    -- leaving the next reader to rebuild against the new revision.
    RETURN result;
  END IF;
  INSERT INTO private.public_read_snapshots(kind, revision, payload)
    VALUES (p_kind, stamp, result)
    ON CONFLICT (kind) DO UPDATE SET payload = excluded.payload, revision = excluded.revision, built_at = now();
  RETURN result;
END;
$$;

REVOKE ALL ON FUNCTION public.get_public_read_snapshot(text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.get_public_read_snapshot(text) TO service_role;
