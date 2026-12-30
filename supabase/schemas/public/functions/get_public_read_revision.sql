-- Same counter strategy as public_models_page_input_signature, with a transactional
-- routing revision for visibility and an explicit clock for scheduled changes.
CREATE OR REPLACE FUNCTION public.get_public_read_revision(p_kind text)
RETURNS text LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  inputs text[];
  boundary timestamptz;
  changes text;
BEGIN
  IF p_kind = 'subscriptions' THEN
    inputs := ARRAY['v2_labs','v2_subscription_plans','v2_subscription_plan_offers',
      'v2_subscription_offer_prices','v2_subscription_plan_allowances','v2_subscription_plan_features',
      'v2_subscription_plan_models','v2_subscription_plan_model_usage'];
    SELECT max(t) INTO boundary FROM (
      SELECT effective_from, effective_to FROM public.v2_subscription_plans
      UNION ALL SELECT effective_from, effective_to FROM public.v2_subscription_plan_offers
      UNION ALL SELECT effective_from, effective_to FROM public.v2_subscription_offer_prices
      UNION ALL SELECT effective_from, effective_to FROM public.v2_subscription_plan_allowances
      UNION ALL SELECT effective_from, effective_to FROM public.v2_subscription_plan_features
      UNION ALL SELECT effective_from, effective_to FROM public.v2_subscription_plan_models
    ) w CROSS JOIN LATERAL (VALUES(w.effective_from),(w.effective_to)) b(t) WHERE t <= now();
  ELSIF p_kind = 'benchmarks' THEN
    inputs := ARRAY['v2_benchmark_sources'];
    boundary := greatest(
      (SELECT max(effective_to) FROM public.v2_benchmark_results WHERE effective_to <= now()),
      (SELECT max(released_at) FROM public.v2_models WHERE released_at <= now())
    );
  ELSIF p_kind IN ('pricing','monitor') THEN
    inputs := CASE WHEN p_kind = 'monitor' THEN ARRAY['v2_labs','public_monitor_weekly_usage']
                   ELSE ARRAY[]::text[] END;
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
  SELECT string_agg(relname || ':' || (n_tup_ins + n_tup_upd + n_tup_del), ',' ORDER BY relname)
    INTO changes FROM pg_catalog.pg_stat_all_tables
    WHERE schemaname = 'public' AND relname = ANY(inputs);
  RETURN md5(concat_ws('|', p_kind, public.gateway_catalogue_revision(), changes,
    extract(epoch FROM boundary), extract(epoch FROM pg_postmaster_start_time())));
END;
$$;

REVOKE ALL ON FUNCTION public.get_public_read_revision(text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.get_public_read_revision(text) TO service_role;
