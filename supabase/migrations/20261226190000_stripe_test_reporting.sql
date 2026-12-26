ALTER TABLE public.credit_ledger ADD COLUMN is_test boolean NOT NULL DEFAULT false;

CREATE OR REPLACE FUNCTION public.stripe_apply_payment_intent_credit (
  p_workspace_id      uuid,
  p_payment_intent_id text,
  p_kind              text,
  p_amount_nanos      bigint,
  p_event_time        timestamp with time zone DEFAULT now()
)
  RETURNS TABLE (
    applied              boolean,
    before_balance_nanos bigint,
    after_balance_nanos  bigint,
    status               text
  )
  LANGUAGE plpgsql
  SECURITY DEFINER
  SET search_path TO 'public'
  AS $function$
declare
    v_existing public.credit_ledger%rowtype;
    v_before bigint;
    v_after bigint;
    v_kind text;
    v_test boolean := coalesce(p_kind in ('sandbox_top_up', 'sandbox_top_up_one_off', 'sandbox_auto_top_up'), false);
begin
    if p_workspace_id is null then
        raise exception 'missing_workspace_id';
    end if;

    if coalesce(trim(p_payment_intent_id), '') = '' then
        raise exception 'missing_payment_intent_id';
    end if;

    if p_amount_nanos is null or p_amount_nanos <= 0 then
        raise exception 'invalid_amount_nanos';
    end if;

    -- Preserve the existing RPC signature and wallet kind for sandbox credits.
    v_kind := case when v_test then substr(p_kind, 9) else lower(coalesce(trim(p_kind), '')) end;
    v_kind := case v_kind
        when 'top_up_one_off' then 'top_up_one_off'
        when 'auto_top_up' then 'auto_top_up'
        else 'top_up'
    end;

    select *
    into v_existing
    from public.credit_ledger
    where ref_type = 'Stripe_Payment_Intent'
      and ref_id = p_payment_intent_id
    for update;

    if found and v_existing.workspace_id is not null and v_existing.workspace_id <> p_workspace_id then
        raise exception 'payment_intent_workspace_mismatch';
    end if;

    if found and lower(coalesce(v_existing.status, '')) in ('paid', 'succeeded') then
        return query
        select
            false,
            coalesce(v_existing.before_balance_nanos, 0)::bigint,
            coalesce(v_existing.after_balance_nanos, 0)::bigint,
            coalesce(v_existing.status, 'Paid');
        return;
    end if;

    if not found then
        insert into public.credit_ledger (
            workspace_id,
            kind,
            amount_nanos,
            before_balance_nanos,
            after_balance_nanos,
            ref_type,
            ref_id,
            status,
            event_time
        ) values (
            p_workspace_id,
            v_kind,
            0,
            0,
            0,
            'Stripe_Payment_Intent',
            p_payment_intent_id,
            'Applying',
            coalesce(p_event_time, now())
        );
    end if;

    update public.wallets
    set balance_nanos = balance_nanos + p_amount_nanos,
        -- A credited auto top-up has settled, so the next low balance may trigger another.
        auto_top_up_in_flight_until = case when v_kind = 'auto_top_up' then null else auto_top_up_in_flight_until end,
        updated_at = now()
    where workspace_id = p_workspace_id
    returning balance_nanos - p_amount_nanos, balance_nanos
    into v_before, v_after;

    if not found then
        raise exception 'wallet_not_found';
    end if;

    update public.credit_ledger
    set workspace_id = p_workspace_id,
        kind = v_kind,
        is_test = v_test,
        amount_nanos = p_amount_nanos,
        before_balance_nanos = v_before,
        after_balance_nanos = v_after,
        status = 'Paid',
        event_time = coalesce(p_event_time, now())
    where ref_type = 'Stripe_Payment_Intent'
      and ref_id = p_payment_intent_id;

    return query
    select true, v_before, v_after, 'Paid';
end;
$function$;

GRANT EXECUTE ON FUNCTION "public"."stripe_apply_payment_intent_credit"(uuid, text, text, bigint, timestamp WITH time zone) TO "service_role";

REVOKE ALL ON FUNCTION "public"."stripe_apply_payment_intent_credit"(uuid, text, text, bigint, timestamp WITH time zone) FROM "postgres";

GRANT EXECUTE ON FUNCTION "public"."stripe_apply_payment_intent_credit"(uuid, text, text, bigint, timestamp WITH time zone) TO "postgres";

REVOKE ALL ON FUNCTION "public"."stripe_apply_payment_intent_credit"(uuid, text, text, bigint, timestamp WITH time zone) FROM PUBLIC, "anon", "authenticated";

CREATE OR REPLACE FUNCTION public.posthog_growth_weekly(
  p_as_of timestamptz,
  p_excluded uuid[]
)
RETURNS TABLE (
  week_start date, signups bigint, new_workspaces bigint, first_keys bigint,
  first_requests bigint, first_topups bigint, activated_same_week bigint,
  paid_same_week bigint, topups_usd numeric, topups_30d_usd numeric,
  payers_30d bigint, active_workspaces bigint, previous_active bigint,
  returning_workspaces bigint, mrr_usd numeric, unpriced_subscriptions bigint
)
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path TO ''
SET timezone TO 'UTC'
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
    WHERE l.ref_type = 'Stripe_Payment_Intent' AND l.amount_nanos > 0 AND NOT l.is_test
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

REVOKE ALL ON FUNCTION public.posthog_growth_weekly(timestamptz, uuid[]) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.posthog_growth_weekly(timestamptz, uuid[]) TO service_role;
