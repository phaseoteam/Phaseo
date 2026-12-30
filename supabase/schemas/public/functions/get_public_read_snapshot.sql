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
