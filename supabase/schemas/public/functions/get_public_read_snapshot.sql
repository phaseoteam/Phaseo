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
