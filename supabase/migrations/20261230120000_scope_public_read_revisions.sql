-- phaseo:allow-destructive-migration reason: AFTER TRUNCATE triggers invalidate cached reads if a separate operation truncates a source table. This migration removes no rows.
-- Website cache revisions are independent of the gateway's compiled routing catalogue.
-- Empty scope covers shared inputs. The aggregate pricing scope also sees model edits.
CREATE TABLE private.website_revisions (
  domain text NOT NULL,
  scope text NOT NULL,
  revision bigint NOT NULL,
  writer xid8 NOT NULL,
  written_at timestamptz NOT NULL,
  PRIMARY KEY (domain, scope)
);
ALTER TABLE private.website_revisions ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON private.website_revisions FROM PUBLIC, anon, authenticated, service_role;

CREATE FUNCTION private.bump_website_revision(p_domain text, p_scope text)
RETURNS void LANGUAGE sql SECURITY INVOKER SET search_path = '' AS $$
  -- A bulk import should write each affected counter only once per statement.
  INSERT INTO private.website_revisions AS r
  SELECT p_domain, p_scope, 1, pg_current_xact_id(), statement_timestamp()
  WHERE NOT EXISTS (
    SELECT 1 FROM private.website_revisions
    WHERE domain = p_domain AND scope = p_scope
      AND writer = pg_current_xact_id() AND written_at = statement_timestamp()
  )
  ON CONFLICT (domain, scope) DO UPDATE SET revision = r.revision + 1,
    writer = excluded.writer, written_at = excluded.written_at;
$$;
REVOKE ALL ON FUNCTION private.bump_website_revision(text,text) FROM PUBLIC, anon, authenticated;

CREATE FUNCTION private.invalidate_website_reads()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  topic text;
  item jsonb;
  model text;
  previous_model text;
BEGIN
  -- Row triggers do not fire for zero matches. Ignore maintenance timestamps.
  IF TG_OP = 'UPDATE' AND to_jsonb(OLD) - 'updated_at' = to_jsonb(NEW) - 'updated_at' THEN
    RETURN NULL;
  END IF;
  -- Multi-statement catalogue writers can already hold this lock. Take it
  -- before any website counter so the later routing trigger cannot invert the order.
  PERFORM 1 FROM private.routing_catalogue_revision WHERE singleton FOR UPDATE;
  FOREACH topic IN ARRAY TG_ARGV LOOP
    IF topic = 'benchmarks' AND TG_TABLE_NAME = 'v2_model_provider_routes' AND TG_OP <> 'TRUNCATE' THEN
      -- Rankings exclude models served through stealth routes.
      IF NOT (coalesce(OLD.is_stealth, false) OR coalesce(NEW.is_stealth, false)) THEN CONTINUE; END IF;
      IF TG_OP = 'UPDATE' AND OLD.is_stealth IS NOT DISTINCT FROM NEW.is_stealth
        AND OLD.model_slug IS NOT DISTINCT FROM NEW.model_slug THEN CONTINUE; END IF;
    END IF;
    IF topic <> 'model_price' OR TG_OP = 'TRUNCATE' THEN
      PERFORM private.bump_website_revision(CASE WHEN topic = 'model_price' THEN 'pricing' ELSE topic END, '');
      CONTINUE;
    END IF;
    -- Invalidate both sides of a move. Cascades can remove the parent first,
    -- in which case a shared bump is safer than retaining a stale price.
    PERFORM private.bump_website_revision('pricing_all', '');
    FOR item IN SELECT x FROM (VALUES (to_jsonb(OLD)), (to_jsonb(NEW))) v(x) WHERE x IS NOT NULL LOOP
      IF TG_TABLE_NAME = 'v2_model_provider_routes' THEN
        model := item->>'model_slug';
      ELSIF TG_TABLE_NAME = 'v2_pricing_sku_meters' THEN
        SELECT r.model_slug INTO model FROM public.v2_pricing_skus s
          JOIN public.v2_model_provider_routes r USING (provider_model_id)
          WHERE s.sku_id = (item->>'sku_id')::uuid;
      ELSE
        SELECT r.model_slug INTO model FROM public.v2_model_provider_routes r
          WHERE r.provider_model_id = item->>'provider_model_id';
      END IF;
      IF model IS NULL THEN
        PERFORM private.bump_website_revision('pricing', '');
        EXIT;
      END IF;
      IF model IS DISTINCT FROM previous_model THEN
        PERFORM private.bump_website_revision('pricing', model);
        previous_model := model;
      END IF;
    END LOOP;
  END LOOP;
  RETURN NULL;
END;
$$;
REVOKE ALL ON FUNCTION private.invalidate_website_reads() FROM PUBLIC, anon, authenticated;

DO $$
DECLARE
  dep record;
  args text;
BEGIN
  FOR dep IN SELECT * FROM (VALUES
    ('v2_models','subscriptions,benchmarks,monitor'),
    ('v2_model_aliases','monitor'), ('v2_labs','subscriptions,monitor'),
    ('v2_benchmark_sources','benchmarks'), ('v2_benchmark_results','benchmarks'),
    ('v2_benchmarks','benchmarks'),
    ('v2_model_provider_routes','benchmarks,model_price'),
    ('v2_route_capabilities','model_price'), ('v2_route_variants','model_price'),
    ('v2_pricing_skus','model_price'), ('v2_pricing_sku_meters','model_price'),
    ('v2_providers','pricing'), ('v2_provider_regions','pricing'),
    ('v2_service_tiers','pricing'), ('provider_rate_limits','monitor'),
    ('provider_catalog_sources','pricing'), ('provider_catalog_policy_approvals','pricing'),
    ('v2_subscription_plans','subscriptions'), ('v2_subscription_plan_offers','subscriptions'),
    ('v2_subscription_offer_prices','subscriptions'), ('v2_subscription_plan_allowances','subscriptions'),
    ('v2_subscription_plan_features','subscriptions'), ('v2_subscription_plan_models','subscriptions'),
    ('v2_subscription_plan_model_usage','subscriptions')
  ) AS dependencies(tbl, topics) LOOP
    SELECT string_agg(quote_literal(t), ',') INTO args FROM unnest(string_to_array(dep.topics, ',')) t;
    EXECUTE format('CREATE TRIGGER website_read_change AFTER INSERT OR UPDATE OR DELETE ON public.%I
      FOR EACH ROW EXECUTE FUNCTION private.invalidate_website_reads(%s)', dep.tbl, args);
    EXECUTE format('CREATE TRIGGER website_read_reset AFTER TRUNCATE ON public.%I
      FOR EACH STATEMENT EXECUTE FUNCTION private.invalidate_website_reads(%s)', dep.tbl, args);
  END LOOP;
END;
$$;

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
