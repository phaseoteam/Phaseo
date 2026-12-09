CREATE OR REPLACE FUNCTION public.purchase_risk_features (
  p_user_id uuid,
  p_workspace_id uuid,
  p_session_id uuid,
  p_device_hash text
)
  RETURNS jsonb
  LANGUAGE plpgsql
  STABLE
  SECURITY DEFINER
  SET search_path TO ''
  AS $function$
declare
  v_session_created timestamp with time zone;
  v_since timestamp with time zone;
begin
  -- What the purchase risk score in phaseo.app compares a credit purchase against (service role).
  select s.created_at into v_session_created
    from auth.sessions s
    where s.id = p_session_id and s.user_id = p_user_id;
  v_since := coalesce(v_session_created, now());

  return (
    with paid as (
      select l.amount_nanos, l.event_time
        from public.credit_ledger l
        where l.workspace_id = p_workspace_id
          and l.kind in ('top_up', 'auto_top_up')
          and lower(l.status) = 'paid'
          and l.amount_nanos > 0
    ),
    let_through as (
      select r.amount_cents
        from private.purchase_risk_assessments r
        where r.workspace_id = p_workspace_id
          and r.outcome in ('allowed', 'verified')
          and r.created_at > now() - interval '24 hours'
    )
    select jsonb_build_object(
      'account_created_at', u.created_at,
      'email_change_requested_at', u.email_change_sent_at,
      -- A completed password reset: a session signed in through the reset link. (recovery_sent_at is
      -- set by any email sign-in link or code too, and anyone can ask for a reset email.)
      'recovery_completed_at', (
        select max(c.created_at) from auth.mfa_amr_claims c
          join auth.sessions s on s.id = c.session_id
          where s.user_id = p_user_id and c.authentication_method = 'recovery'
      ),
      -- An authenticator confirms only once every one on the account is a day old: someone with a
      -- stolen session could otherwise add their own and confirm with it. Until then, email codes.
      'has_totp', exists (
        select 1 from auth.mfa_factors f
        where f.user_id = p_user_id and f.factor_type = 'totp' and f.status = 'verified'
      ) and not exists (
        select 1 from auth.mfa_factors f
        where f.user_id = p_user_id and f.factor_type = 'totp' and f.status = 'verified'
          and f.created_at > now() - interval '24 hours'
      ),
      'totp_created_at', (
        select max(f.created_at) from auth.mfa_factors f
        where f.user_id = p_user_id and f.factor_type = 'totp' and f.status = 'verified'
      ),
      'session_created_at', v_session_created,
      -- An API key, management key or member added to the workspace in the last hour: the usual
      -- steps of a takeover before spending.
      'access_added_at', greatest(
        (select max(k.created_at) from public.keys k
          where k.workspace_id = p_workspace_id and k.created_at > now() - interval '1 hour'),
        (select max(mk.created_at) from public.management_keys mk
          where mk.workspace_id = p_workspace_id and mk.created_at > now() - interval '1 hour'),
        (select max(wm.joined_at) from public.workspace_members wm
          where wm.workspace_id = p_workspace_id and wm.joined_at > now() - interval '1 hour')
      ),
      -- Supabase Auth's log times are right even though its IPs are our servers'. Activity counts
      -- up to this session's start, or up to a day ago in a long session (its refreshes are use
      -- too), so a daily user who signed in months ago doesn't look dormant.
      'last_activity_before_session', greatest(
        (select max(a.created_at) from auth.audit_log_entries a
          where a.payload->>'actor_id' = p_user_id::text
            and a.payload->>'action' in ('login', 'token_refreshed')
            and a.created_at < greatest(v_since - interval '1 minute', now() - interval '24 hours')
            and a.created_at > now() - interval '400 days'),
        (select (max(d.usage_date) + 1)::timestamp with time zone from public.v2_private_usage_daily d
          where d.workspace_id = p_workspace_id and d.usage_date < greatest(v_since, now() - interval '24 hours')::date)
      ),
      'paid_count', (select count(*) from paid),
      'paid_max_cents', (select max(amount_nanos) / 10000000 from paid),
      'paid_median_cents', (select (percentile_cont(0.5) within group (order by amount_nanos) / 10000000)::bigint from paid),
      'paid_at', coalesce((select jsonb_agg(p.event_time order by p.event_time desc)
        from (select event_time from paid order by event_time desc limit 20) p), '[]'::jsonb),
      'recent_24h_count', greatest(
        (select count(*) from paid where event_time > now() - interval '24 hours'),
        (select count(*) from let_through)),
      'recent_24h_cents', greatest(
        (select coalesce(sum(amount_nanos), 0) / 10000000 from paid where event_time > now() - interval '24 hours'),
        (select coalesce(sum(amount_cents), 0) from let_through)),
      'display_time_zone', (select pu.display_time_zone from public.users pu where pu.user_id = p_user_id),
      'devices', coalesce((select jsonb_agg(jsonb_build_object(
          'current', d.device_hash = p_device_hash,
          'ua_family', d.ua_family,
          'ip_country', d.ip_country,
          'time_zone', d.time_zone,
          'first_seen_at', d.first_seen_at,
          'last_seen_at', d.last_seen_at) order by d.last_seen_at desc)
        from (select * from private.account_devices ad where ad.user_id = p_user_id order by ad.last_seen_at desc limit 20) d), '[]'::jsonb)
    )
    from auth.users u
    where u.id = p_user_id
  );
end;
$function$;

REVOKE ALL ON FUNCTION "public"."purchase_risk_features"(uuid, uuid, uuid, text) FROM PUBLIC, "anon", "authenticated";

REVOKE ALL ON FUNCTION "public"."purchase_risk_features"(uuid, uuid, uuid, text) FROM "postgres";

GRANT EXECUTE ON FUNCTION "public"."purchase_risk_features"(uuid, uuid, uuid, text) TO "postgres";

GRANT EXECUTE ON FUNCTION "public"."purchase_risk_features"(uuid, uuid, uuid, text) TO "service_role";
