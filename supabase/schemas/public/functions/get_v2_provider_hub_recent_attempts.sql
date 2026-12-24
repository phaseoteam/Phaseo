CREATE OR REPLACE FUNCTION public.get_v2_provider_hub_recent_attempts(
  p_provider_slug text,
  p_model_slug text,
  p_as_of timestamptz
)
RETURNS TABLE (
  service_tier text,
  first_attempts integer,
  first_successes integer,
  retries integer,
  retry_successes integer
)
LANGUAGE sql STABLE SECURITY INVOKER
SET search_path = ''
AS $function$
  WITH routes AS MATERIALIZED (
    SELECT r.provider_model_id
    FROM public.v2_model_provider_routes r
    JOIN public.v2_models m ON m.model_slug = r.model_slug
    WHERE r.provider_slug = p_provider_slug AND r.model_slug = p_model_slug
      AND r.access_scope = 'public' AND NOT r.is_stealth
      AND r.routing_enabled AND r.phaseo_status = 'enabled'
      AND r.status IN ('active', 'degraded')
      AND r.provider_availability_status IN ('available', 'preview', 'limited_access')
      AND NOT m.hidden AND m.status = 'active'
      AND (m.released_at IS NULL OR m.released_at <= p_as_of)
      AND (r.effective_from IS NULL OR r.effective_from <= p_as_of)
      AND (r.effective_to IS NULL OR r.effective_to > p_as_of)
    LIMIT 51
  ), sample AS (
    SELECT recent.*
    FROM routes r
    -- Bound each route's index scan before taking the latest 500 across all routes and tiers.
    CROSS JOIN LATERAL (
      SELECT a.started_at, a.attempt_id, a.attempt_number, a.success,
             coalesce(f.service_tier_slug, 'standard') AS tier
      FROM public.v2_request_attempts a
      JOIN public.v2_request_facts f ON f.request_event_id = a.request_event_id
      WHERE a.provider_model_id = r.provider_model_id
        AND a.started_at >= p_as_of - interval '1 hour' AND a.started_at < p_as_of
        AND f.public_reporting_allowed AND NOT f.byok
        AND a.safe_metadata->>'key_source' = 'gateway'
      ORDER BY a.started_at DESC, a.attempt_id DESC
      LIMIT 500
    ) recent
    WHERE (SELECT count(*) FROM routes) <= 50
    ORDER BY recent.started_at DESC, recent.attempt_id DESC
    LIMIT 500
  )
  SELECT tier,
         (count(*) FILTER (WHERE attempt_number = 1))::integer,
         (count(*) FILTER (WHERE attempt_number = 1 AND success))::integer,
         (count(*) FILTER (WHERE attempt_number > 1))::integer,
         (count(*) FILTER (WHERE attempt_number > 1 AND success))::integer
  FROM sample
  GROUP BY tier
  HAVING count(*) >= 10;
$function$;

REVOKE ALL ON FUNCTION public.get_v2_provider_hub_recent_attempts(text, text, timestamptz) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.get_v2_provider_hub_recent_attempts(text, text, timestamptz) TO service_role;
