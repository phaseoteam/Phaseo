SET local check_function_bodies = off;

CREATE OR REPLACE FUNCTION public.posthog_growth_weekly (
  p_as_of    timestamp with time zone,
  p_excluded uuid[]
)
  RETURNS TABLE (
    week_start             date,
    signups                bigint,
    new_workspaces         bigint,
    first_keys             bigint,
    first_requests         bigint,
    first_topups           bigint,
    activated_same_week    bigint,
    paid_same_week         bigint,
    topups_usd             numeric,
    topups_30d_usd         numeric,
    payers_30d             bigint,
    active_workspaces      bigint,
    previous_active        bigint,
    returning_workspaces   bigint,
    mrr_usd                numeric,
    unpriced_subscriptions bigint
  )
  LANGUAGE sql
  STABLE
  SECURITY DEFINER
  SET search_path TO ''
  SET "TimeZone" TO 'UTC'
  AS $function$
  WITH weeks AS (
    SELECT d, least(d + interval '7 days', p_as_of) AS cutoff
    FROM generate_series(date_trunc('week', p_as_of) - interval '11 weeks',
                         date_trunc('week', p_as_of), interval '1 week') AS d
  ), people AS (
    SELECT user_id, created_at FROM public.users WHERE role <> 'admin'
  ), eligible AS (
    SELECT w.id, w.created_at
    FROM public.workspaces w JOIN people p ON p.user_id = w.owner_user_id
    WHERE NOT (w.id = ANY(p_excluded))
  ), payments AS (
    SELECT l.workspace_id, coalesce(l.event_time, l.created_at) AS paid_at, l.amount_nanos
    FROM public.credit_ledger l JOIN eligible w ON w.id = l.workspace_id
    WHERE l.ref_type = 'Stripe_Payment_Intent' AND l.amount_nanos > 0
      AND l.kind IN ('top_up', 'top_up_one_off', 'auto_top_up')
      AND lower(l.status) IN ('paid', 'succeeded')
  ), milestones AS MATERIALIZED (
    SELECT w.id, w.created_at, k.first_key, f.first_payment,
      -- Use the partial workspace/time index instead of scanning request history.
      (SELECT r.created_at FROM public.gateway_requests r
       WHERE r.workspace_id = w.id AND r.success IS TRUE
         AND r.provider IS DISTINCT FROM 'fake-provider'
       ORDER BY r.created_at LIMIT 1) AS first_request
    FROM eligible w
    LEFT JOIN (
      SELECT workspace_id, min(created_at) AS first_key FROM public.keys
      WHERE key_kind = 'standard' AND name NOT IN ('__chat_route_managed_key__', '__slack_agent_managed_key__')
      GROUP BY workspace_id
    ) k ON k.workspace_id = w.id
    LEFT JOIN (
      SELECT workspace_id, min(paid_at) AS first_payment FROM payments GROUP BY workspace_id
    ) f ON f.workspace_id = w.id
  ), activity AS (
    SELECT DISTINCT a.workspace_id, date_trunc('week', a.usage_date::timestamp)::date AS wk
    FROM public.v2_private_usage_daily a JOIN eligible w ON w.id = a.workspace_id
    WHERE a.usage_date >= date_trunc('week', p_as_of)::date - 84
      AND a.usage_date <= p_as_of::date AND a.successful_requests > 0
      AND (a.provider_model_id IS NULL OR a.provider_model_id NOT LIKE 'fake-provider:%')
  ), subscriptions AS (
    SELECT coalesce(sum(q.monthly_price_cents), 0)::numeric / 100 AS usd,
           count(*) FILTER (WHERE q.monthly_price_cents IS NULL) AS unpriced
    FROM public.workspace_addon_subscriptions s JOIN eligible w ON w.id = s.workspace_id
    LEFT JOIN public.workspace_enterprise_quotes q ON q.id = s.quote_id AND q.workspace_id = s.workspace_id
    WHERE s.status = 'active' AND s.provider_subscription_id IS NOT NULL
      AND (s.metadata ->> 'demo') IS DISTINCT FROM 'true'
  )
  SELECT d::date,
    (SELECT count(*) FROM people WHERE created_at >= d AND created_at < cutoff),
    count(*) FILTER (WHERE m.created_at >= d AND m.created_at < cutoff),
    count(*) FILTER (WHERE first_key >= d AND first_key < cutoff),
    count(*) FILTER (WHERE first_request >= d AND first_request < cutoff),
    count(*) FILTER (WHERE first_payment >= d AND first_payment < cutoff),
    count(*) FILTER (WHERE m.created_at >= d AND m.created_at < cutoff AND first_request >= d AND first_request < cutoff),
    count(*) FILTER (WHERE m.created_at >= d AND m.created_at < cutoff AND first_payment >= d AND first_payment < cutoff),
    (SELECT coalesce(sum(amount_nanos), 0) / 1e9 FROM payments WHERE paid_at >= d AND paid_at < cutoff),
    (SELECT coalesce(sum(amount_nanos), 0) / 1e9 FROM payments WHERE paid_at >= cutoff - interval '30 days' AND paid_at < cutoff),
    (SELECT count(DISTINCT workspace_id) FROM payments WHERE paid_at >= cutoff - interval '30 days' AND paid_at < cutoff),
    (SELECT count(*) FROM activity WHERE wk = d::date),
    (SELECT count(*) FROM activity WHERE wk = d::date - 7),
    (SELECT count(*) FROM activity a JOIN activity b USING (workspace_id) WHERE a.wk = d::date AND b.wk = d::date - 7),
    CASE WHEN d = date_trunc('week', p_as_of) THEN (SELECT usd FROM subscriptions) END,
    CASE WHEN d = date_trunc('week', p_as_of) THEN (SELECT unpriced FROM subscriptions) END
  FROM weeks LEFT JOIN milestones m ON true
  GROUP BY d, cutoff ORDER BY d DESC;
$function$;

REVOKE ALL ON FUNCTION "public"."posthog_growth_weekly"(timestamp WITH time zone, uuid[]) FROM PUBLIC, "anon", "authenticated";

REVOKE ALL ON FUNCTION "public"."posthog_growth_weekly"(timestamp WITH time zone, uuid[]) FROM "postgres";

GRANT EXECUTE ON FUNCTION "public"."posthog_growth_weekly"(timestamp WITH time zone, uuid[]) TO "postgres";

GRANT EXECUTE ON FUNCTION "public"."posthog_growth_weekly"(timestamp WITH time zone, uuid[]) TO "service_role";
