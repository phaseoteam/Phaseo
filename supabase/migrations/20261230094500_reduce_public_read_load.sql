-- phaseo:allow-destructive-migration reason: the update trigger replaces only derived rows for the changed Artificial Analysis snapshot.
-- Service-only public website reads. Install before the web-api Worker.
CREATE OR REPLACE FUNCTION public.resolve_visible_model(p_slug text)
RETURNS text LANGUAGE sql STABLE SECURITY INVOKER SET search_path = ''
AS $$
  SELECT m.model_slug FROM public.v2_models m
  WHERE m.model_slug = coalesce((
    SELECT a.model_slug FROM public.v2_model_aliases a
    WHERE a.alias_slug = lower(btrim(p_slug)) AND a.enabled
  ), lower(btrim(p_slug)))
  AND m.hidden IS FALSE AND lower(btrim(coalesce(m.status, ''))) <> 'disabled';
$$;

REVOKE ALL ON FUNCTION public.resolve_visible_model(text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.resolve_visible_model(text) TO service_role;

CREATE TABLE private.public_read_snapshots (
  kind text PRIMARY KEY,
  revision text NOT NULL,
  payload jsonb NOT NULL,
  built_at timestamptz NOT NULL DEFAULT now()
);
REVOKE ALL ON TABLE private.public_read_snapshots FROM PUBLIC, anon, authenticated;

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

-- Use POST (VOLATILE) so a waiter can see a concurrent builder's committed
-- result after acquiring the lock. Never reuse stale visibility or pricing.
CREATE OR REPLACE FUNCTION public.get_public_read_snapshot(p_kind text)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  stamp text;
  result jsonb;
BEGIN
  IF p_kind IS NULL OR p_kind NOT IN ('monitor','benchmarks') THEN
    RAISE EXCEPTION 'unknown snapshot' USING ERRCODE = '22023';
  END IF;
  FOR attempt IN 1..2 LOOP
    stamp := public.get_public_read_revision(p_kind);
    SELECT payload INTO result FROM private.public_read_snapshots
      WHERE kind = p_kind AND revision = stamp AND built_at > now() - interval '15 minutes';
    IF FOUND THEN RETURN result; END IF;
    IF attempt = 1 THEN
      PERFORM pg_advisory_xact_lock(hashtextextended('public_read_snapshot:' || p_kind, 0));
    END IF;
  END LOOP;

  IF p_kind = 'monitor' THEN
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
  IF stamp IS DISTINCT FROM public.get_public_read_revision(p_kind) THEN
    -- The build was one consistent statement. Serve it to this caller only,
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

CREATE TABLE private.aa_public_models (
  snapshot_id uuid NOT NULL REFERENCES public.artificial_analysis_public_snapshots(snapshot_id) ON DELETE CASCADE,
  source_id text NOT NULL,
  model_slug text NOT NULL,
  data jsonb NOT NULL,
  PRIMARY KEY (snapshot_id, source_id)
);
REVOKE ALL ON TABLE private.aa_public_models FROM PUBLIC, anon, authenticated;
GRANT SELECT ON TABLE private.aa_public_models TO service_role;

CREATE OR REPLACE FUNCTION private.project_aa_public_models(p_snapshot_id uuid, p_payload jsonb)
RETURNS void LANGUAGE sql SECURITY DEFINER SET search_path = ''
AS $$
  INSERT INTO private.aa_public_models(snapshot_id, source_id, model_slug, data)
  SELECT p_snapshot_id, m->>'id', owner->>'model_id', m - 'sourceData'
  FROM jsonb_array_elements(p_payload->'models') m
  JOIN jsonb_array_elements(p_payload->'matching'->'sources') owner ON owner->>'id' = m->>'id'
  WHERE owner->>'model_id' IS NOT NULL
  ON CONFLICT (snapshot_id, source_id) DO NOTHING;
$$;
REVOKE ALL ON FUNCTION private.project_aa_public_models(uuid,jsonb) FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION private.on_aa_public_snapshot()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
BEGIN
  IF TG_OP = 'UPDATE' THEN
    DELETE FROM private.aa_public_models WHERE snapshot_id = OLD.snapshot_id;
  END IF;
  PERFORM private.project_aa_public_models(NEW.snapshot_id, NEW.payload);
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION private.on_aa_public_snapshot() FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.get_artificial_analysis_public_models(
  p_model_slug text DEFAULT NULL, p_major integer DEFAULT NULL, p_limit integer DEFAULT 50, p_offset integer DEFAULT 0
) RETURNS jsonb LANGUAGE sql STABLE SECURITY INVOKER SET search_path = ''
AS $function$
  WITH snapshot AS (
    SELECT * FROM public.artificial_analysis_public_snapshots
    WHERE p_major IS NULL OR major_version = p_major
    ORDER BY major_version DESC, fetched_at DESC LIMIT 1
  ), visible AS MATERIALIZED (
    SELECT m.snapshot_id, m.source_id
    FROM snapshot s JOIN private.aa_public_models m USING (snapshot_id)
    JOIN public.v2_models model ON model.model_slug = m.model_slug AND NOT coalesce(model.hidden, false)
    WHERE p_model_slug IS NULL OR model.model_slug = p_model_slug
  )
  SELECT jsonb_build_object(
    'snapshot_id', s.snapshot_id, 'methodology_version', s.methodology_version, 'fetched_at', s.fetched_at,
    'source_url', s.payload->>'sourceUrl', 'total', (SELECT count(*) FROM visible),
    'models', coalesce((SELECT jsonb_agg(m.data || jsonb_build_object('model_id',m.model_slug) ORDER BY page.source_id)
      FROM (SELECT * FROM visible ORDER BY source_id LIMIT greatest(1, least(coalesce(p_limit, 50), 200))
            OFFSET greatest(0, least(coalesce(p_offset, 0), 10000))) page
      JOIN private.aa_public_models m USING (snapshot_id, source_id)), '[]'::jsonb)
  ) FROM snapshot s;
$function$;
REVOKE ALL ON FUNCTION public.get_artificial_analysis_public_models(text, integer, integer, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.get_artificial_analysis_public_models(text, integer, integer, integer) TO service_role;

CREATE INDEX v2_pricing_skus_effective_from_idx ON public.v2_pricing_skus (effective_from) WHERE effective_from IS NOT NULL;
CREATE INDEX v2_pricing_skus_effective_to_idx ON public.v2_pricing_skus (effective_to) WHERE effective_to IS NOT NULL;

CREATE INDEX v2_model_provider_routes_effective_from_idx ON public.v2_model_provider_routes (effective_from) WHERE effective_from IS NOT NULL;
CREATE INDEX v2_model_provider_routes_effective_to_idx ON public.v2_model_provider_routes (effective_to) WHERE effective_to IS NOT NULL;

CREATE INDEX v2_benchmark_results_expiry_idx ON public.v2_benchmark_results (effective_to) WHERE effective_to IS NOT NULL;

CREATE TRIGGER project_aa_public_models
  AFTER INSERT OR UPDATE OF payload ON public.artificial_analysis_public_snapshots
  FOR EACH ROW EXECUTE FUNCTION private.on_aa_public_snapshot();

-- Historical reads only select the latest publication of each major version.
SELECT private.project_aa_public_models(s.snapshot_id, s.payload)
FROM (SELECT DISTINCT ON (major_version) snapshot_id, payload
      FROM public.artificial_analysis_public_snapshots
      ORDER BY major_version, fetched_at DESC) s;
