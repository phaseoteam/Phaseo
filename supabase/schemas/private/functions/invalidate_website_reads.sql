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
