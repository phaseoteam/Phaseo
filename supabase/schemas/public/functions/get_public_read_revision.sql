-- Keep one-argument callers (including database snapshots) on aggregate revisions.
CREATE FUNCTION public.get_public_read_revision(p_kind text, p_model_slug text)
RETURNS text LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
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
  ELSIF p_kind IN ('pricing','monitor') THEN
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
    WHERE (domain = p_kind AND scope = '')
       OR (p_kind = 'monitor' AND domain = 'pricing' AND scope = '')
       OR (p_kind = 'pricing' AND domain = 'pricing' AND scope = slug)
       OR ((p_kind = 'monitor' OR (p_kind = 'pricing' AND slug IS NULL)) AND domain = 'pricing_all' AND scope = '');
  -- Weekly rollups are bulk refreshed. Keep their existing cheap counter off the write path.
  IF p_kind = 'monitor' THEN
    SELECT concat_ws('|', changes, n_tup_ins + n_tup_upd + n_tup_del) INTO changes
      FROM pg_catalog.pg_stat_all_tables WHERE schemaname = 'public' AND relname = 'public_monitor_weekly_usage';
  END IF;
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
