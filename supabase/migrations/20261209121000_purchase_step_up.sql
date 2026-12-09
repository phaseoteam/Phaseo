-- "Confirm it's you" for credit purchases, driven by a purchase risk score.
-- phaseo.app scores each credit purchase against the account's own history (amounts, purchase
-- times, sign-in activity, devices, countries and time zones) before charging. A purchase that
-- does not look like the account's owner asks for an authenticator-app code (accounts with
-- two-factor sign-in) or an emailed code first. Supabase Auth records our servers' IP and user
-- agent, not the visitor's, so phaseo.app keeps its own per-browser record (account_devices).
-- Everything here is service-role only.

CREATE TABLE "private"."purchase_risk_assessments" (
  "id"               uuid                     NOT NULL DEFAULT gen_random_uuid(),
  "created_at"       timestamp with time zone NOT NULL DEFAULT now(),
  "user_id"          uuid                     NOT NULL,
  "workspace_id"     uuid                     NOT NULL,
  "session_id"       uuid,
  "flow"             text                     NOT NULL,
  "amount_cents"     integer                  NOT NULL,
  "score"            integer                  NOT NULL,
  "band"             text                     NOT NULL,
  "signals"          jsonb                    NOT NULL DEFAULT '[]'::jsonb,
  "context"          jsonb                    NOT NULL DEFAULT '{}'::jsonb,
  "outcome"          text                     NOT NULL,
  "verified_at"      timestamp with time zone,
  "verified_method"  text,
  CONSTRAINT "purchase_risk_assessments_pkey" PRIMARY KEY (id),
  CONSTRAINT "purchase_risk_assessments_user_id_fkey" FOREIGN KEY (user_id) REFERENCES auth.users(id) ON DELETE CASCADE,
  CONSTRAINT "purchase_risk_assessments_workspace_id_fkey" FOREIGN KEY (workspace_id) REFERENCES public.workspaces(id) ON DELETE CASCADE,
  CONSTRAINT "purchase_risk_assessments_flow_check" CHECK ((flow = ANY (ARRAY['saved_card'::text, 'checkout'::text]))),
  CONSTRAINT "purchase_risk_assessments_band_check" CHECK ((band = ANY (ARRAY['allow'::text, 'confirm'::text, 'confirm_fresh'::text, 'hold'::text]))),
  CONSTRAINT "purchase_risk_assessments_outcome_check" CHECK ((outcome = ANY (ARRAY['allowed'::text, 'step_up_required'::text, 'verified'::text, 'held'::text]))),
  CONSTRAINT "purchase_risk_assessments_method_check" CHECK (((verified_method IS NULL) OR (verified_method = ANY (ARRAY['email'::text, 'totp'::text])))),
  CONSTRAINT "purchase_risk_assessments_amount_check" CHECK ((amount_cents > 0)),
  CONSTRAINT "purchase_risk_assessments_score_check" CHECK (((score >= 0) AND (score <= 100)))
);

CREATE INDEX "purchase_risk_assessments_user_created_idx" ON "private"."purchase_risk_assessments" USING btree (user_id, created_at DESC);

CREATE INDEX "purchase_risk_assessments_workspace_created_idx" ON "private"."purchase_risk_assessments" USING btree (workspace_id, created_at DESC);

ALTER TABLE "private"."purchase_risk_assessments"
  ENABLE ROW LEVEL SECURITY;

COMMENT ON TABLE "private"."purchase_risk_assessments" IS 'One row per credit purchase attempt from phaseo.app: the risk score, the signals behind it, the request context (IP country, time zones, browser family; no IP address) and what happened (allowed, sent to "Confirm it''s you", confirmed, or held). Kept to tune the score.';

CREATE TABLE "private"."account_devices" (
  "user_id"        uuid                     NOT NULL,
  "device_hash"    text                     NOT NULL,
  "ua_family"      text,
  "ip_country"     text,
  "time_zone"      text,
  "first_seen_at"  timestamp with time zone NOT NULL DEFAULT now(),
  "last_seen_at"   timestamp with time zone NOT NULL DEFAULT now(),
  CONSTRAINT "account_devices_pkey" PRIMARY KEY (user_id, device_hash),
  CONSTRAINT "account_devices_user_id_fkey" FOREIGN KEY (user_id) REFERENCES auth.users(id) ON DELETE CASCADE,
  CONSTRAINT "account_devices_hash_format" CHECK ((device_hash ~ '^[0-9a-f]{64}$'::text)),
  CONSTRAINT "account_devices_field_lengths" CHECK (((char_length(COALESCE(ua_family, ''::text)) <= 64) AND (char_length(COALESCE(ip_country, ''::text)) <= 2) AND (char_length(COALESCE(time_zone, ''::text)) <= 64)))
);

CREATE INDEX "account_devices_user_last_seen_idx" ON "private"."account_devices" USING btree (user_id, last_seen_at DESC);

ALTER TABLE "private"."account_devices"
  ENABLE ROW LEVEL SECURITY;

COMMENT ON TABLE "private"."account_devices" IS 'Browsers each person has used phaseo.app from (a hash of a random id the browser keeps), with the browser family, IP country and time zone last seen. Written at most once a day per browser (public.account_device_seen). Supabase Auth records our servers, not the visitor, so this is the only device and location history; the purchase risk score reads it.';

CREATE TABLE "private"."step_up_challenges" (
  "id"             uuid                     NOT NULL DEFAULT gen_random_uuid(),
  "user_id"        uuid                     NOT NULL,
  "session_id"     uuid                     NOT NULL,
  "purpose"        text                     NOT NULL,
  "assessment_id"  uuid,
  "code_hash"      text                     NOT NULL,
  "attempts"       integer                  NOT NULL DEFAULT 0,
  "created_at"     timestamp with time zone NOT NULL DEFAULT now(),
  "expires_at"     timestamp with time zone NOT NULL,
  "consumed_at"    timestamp with time zone,
  CONSTRAINT "step_up_challenges_pkey" PRIMARY KEY (id),
  CONSTRAINT "step_up_challenges_user_id_fkey" FOREIGN KEY (user_id) REFERENCES auth.users(id) ON DELETE CASCADE,
  CONSTRAINT "step_up_challenges_assessment_id_fkey" FOREIGN KEY (assessment_id) REFERENCES private.purchase_risk_assessments(id) ON DELETE CASCADE,
  CONSTRAINT "step_up_challenges_purpose_check" CHECK ((purpose = 'purchase'::text)),
  CONSTRAINT "step_up_challenges_code_hash_format" CHECK ((code_hash ~ '^[0-9a-f]{64}$'::text))
);

CREATE INDEX "step_up_challenges_user_created_idx" ON "private"."step_up_challenges" USING btree (user_id, created_at DESC);

ALTER TABLE "private"."step_up_challenges"
  ENABLE ROW LEVEL SECURITY;

COMMENT ON TABLE "private"."step_up_challenges" IS '"Confirm it''s you" email codes (hashed), each tied to the session that asked for it: 10 minutes, 5 tries, one use (public.step_up_email_start / step_up_email_verify).';

CREATE TABLE "private"."step_up_grants" (
  "id"             uuid                     NOT NULL DEFAULT gen_random_uuid(),
  "user_id"        uuid                     NOT NULL,
  "session_id"     uuid                     NOT NULL,
  "purpose"        text                     NOT NULL,
  "assessment_id"  uuid,
  "method"         text                     NOT NULL,
  "granted_at"     timestamp with time zone NOT NULL DEFAULT now(),
  "expires_at"     timestamp with time zone NOT NULL,
  CONSTRAINT "step_up_grants_pkey" PRIMARY KEY (id),
  CONSTRAINT "step_up_grants_user_id_fkey" FOREIGN KEY (user_id) REFERENCES auth.users(id) ON DELETE CASCADE,
  CONSTRAINT "step_up_grants_purpose_check" CHECK ((purpose = 'purchase'::text)),
  CONSTRAINT "step_up_grants_method_check" CHECK ((method = 'email'::text))
);

CREATE INDEX "step_up_grants_session_idx" ON "private"."step_up_grants" USING btree (session_id, purpose, expires_at DESC);

ALTER TABLE "private"."step_up_grants"
  ENABLE ROW LEVEL SECURITY;

COMMENT ON TABLE "private"."step_up_grants" IS 'A confirmed "Confirm it''s you" email code: lets that session do the action for 10 minutes (or, with assessment_id, that one purchase). Authenticator-app confirmations need no row: they are read from the session token''s own sign-in methods.';

CREATE OR REPLACE FUNCTION public.account_device_seen (
  p_user_id uuid,
  p_device_hash text,
  p_ua_family text,
  p_ip_country text,
  p_time_zone text
)
  RETURNS void
  LANGUAGE plpgsql
  SECURITY DEFINER
  SET search_path TO ''
  AS $function$
begin
  -- Called by phaseo.app (service role) at most once a day per browser, and with each purchase.
  -- Keeps the first time a browser was seen; the rest is the latest seen.
  if p_user_id is null or p_device_hash is null or p_device_hash !~ '^[0-9a-f]{64}$' then
    raise exception using errcode = '22023', message = 'invalid_device';
  end if;
  insert into private.account_devices as d (user_id, device_hash, ua_family, ip_country, time_zone)
  values (
    p_user_id,
    p_device_hash,
    left(nullif(p_ua_family, ''), 64),
    case when p_ip_country ~ '^[A-Z][A-Z0-9]$' then p_ip_country end,
    left(nullif(p_time_zone, ''), 64)
  )
  on conflict (user_id, device_hash) do update
    set ua_family = coalesce(excluded.ua_family, d.ua_family),
        ip_country = coalesce(excluded.ip_country, d.ip_country),
        time_zone = coalesce(excluded.time_zone, d.time_zone),
        last_seen_at = now();
end;
$function$;

REVOKE ALL ON FUNCTION "public"."account_device_seen"(uuid, text, text, text, text) FROM PUBLIC, "anon", "authenticated";

REVOKE ALL ON FUNCTION "public"."account_device_seen"(uuid, text, text, text, text) FROM "postgres";

GRANT EXECUTE ON FUNCTION "public"."account_device_seen"(uuid, text, text, text, text) TO "postgres";

GRANT EXECUTE ON FUNCTION "public"."account_device_seen"(uuid, text, text, text, text) TO "service_role";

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

CREATE OR REPLACE FUNCTION public.purchase_risk_record (
  p_user_id uuid,
  p_workspace_id uuid,
  p_session_id uuid,
  p_flow text,
  p_amount_cents integer,
  p_score integer,
  p_band text,
  p_signals jsonb,
  p_context jsonb,
  p_outcome text
)
  RETURNS uuid
  LANGUAGE sql
  SECURITY DEFINER
  SET search_path TO ''
  AS $function$
  -- Logs a purchase risk assessment from phaseo.app (service role); returns its id.
  insert into private.purchase_risk_assessments
    (user_id, workspace_id, session_id, flow, amount_cents, score, band, signals, context, outcome)
  values
    (p_user_id, p_workspace_id, p_session_id, p_flow, p_amount_cents, p_score, p_band,
     coalesce(p_signals, '[]'::jsonb), coalesce(p_context, '{}'::jsonb), p_outcome)
  returning id;
$function$;

REVOKE ALL ON FUNCTION "public"."purchase_risk_record"(uuid, uuid, uuid, text, integer, integer, text, jsonb, jsonb, text) FROM PUBLIC, "anon", "authenticated";

REVOKE ALL ON FUNCTION "public"."purchase_risk_record"(uuid, uuid, uuid, text, integer, integer, text, jsonb, jsonb, text) FROM "postgres";

GRANT EXECUTE ON FUNCTION "public"."purchase_risk_record"(uuid, uuid, uuid, text, integer, integer, text, jsonb, jsonb, text) TO "postgres";

GRANT EXECUTE ON FUNCTION "public"."purchase_risk_record"(uuid, uuid, uuid, text, integer, integer, text, jsonb, jsonb, text) TO "service_role";

CREATE OR REPLACE FUNCTION public.purchase_risk_confirm (
  p_assessment_id uuid,
  p_user_id uuid,
  p_session_id uuid,
  p_workspace_id uuid,
  p_amount_cents integer,
  p_method text
)
  RETURNS jsonb
  LANGUAGE plpgsql
  SECURITY DEFINER
  SET search_path TO ''
  AS $function$
declare
  v_row private.purchase_risk_assessments%rowtype;
begin
  -- A retried purchase after "Confirm it's you" (service role). The assessment must be this
  -- person's, from this session, for this workspace and amount, and under 15 minutes old.
  -- Without p_method it is only read. With p_method this call confirms it, once: a confirmation
  -- pays for one purchase, so a second call (or a reused id) gets null and is scored afresh.
  select * into v_row
    from private.purchase_risk_assessments r
    where r.id = p_assessment_id
      and r.user_id = p_user_id
      and r.session_id is not distinct from p_session_id
      and r.workspace_id = p_workspace_id
      and r.amount_cents = p_amount_cents
      and r.created_at > now() - interval '15 minutes'
    for update;
  if not found then
    return null;
  end if;
  if p_method is not null then
    if v_row.outcome <> 'step_up_required' then
      return null;
    end if;
    update private.purchase_risk_assessments
      set outcome = 'verified', verified_at = now(), verified_method = p_method
      where id = v_row.id;
    v_row.outcome := 'verified';
  end if;
  return jsonb_build_object(
    'id', v_row.id,
    'created_at', v_row.created_at,
    'band', v_row.band,
    'score', v_row.score,
    'outcome', v_row.outcome,
    'methods', v_row.context->'methods'
  );
end;
$function$;

REVOKE ALL ON FUNCTION "public"."purchase_risk_confirm"(uuid, uuid, uuid, uuid, integer, text) FROM PUBLIC, "anon", "authenticated";

REVOKE ALL ON FUNCTION "public"."purchase_risk_confirm"(uuid, uuid, uuid, uuid, integer, text) FROM "postgres";

GRANT EXECUTE ON FUNCTION "public"."purchase_risk_confirm"(uuid, uuid, uuid, uuid, integer, text) TO "postgres";

GRANT EXECUTE ON FUNCTION "public"."purchase_risk_confirm"(uuid, uuid, uuid, uuid, integer, text) TO "service_role";

CREATE OR REPLACE FUNCTION public.step_up_email_start (
  p_user_id uuid,
  p_session_id uuid,
  p_purpose text,
  p_assessment_id uuid,
  p_code_hash text
)
  RETURNS jsonb
  LANGUAGE plpgsql
  SECURITY DEFINER
  SET search_path TO ''
  AS $function$
declare
  v_id uuid;
  v_expires timestamp with time zone := now() + interval '10 minutes';
begin
  -- A new "Confirm it's you" email code for this session (service role; phaseo.app sends the
  -- email). At most one a minute per session and 5 an hour per person. Earlier unused codes for
  -- the session stop working.
  if exists (
    select 1 from private.step_up_challenges c
    where c.session_id = p_session_id and c.created_at > now() - interval '1 minute'
  ) then
    return jsonb_build_object('status', 'wait');
  end if;
  if (select count(*) from private.step_up_challenges c
      where c.user_id = p_user_id and c.created_at > now() - interval '1 hour') >= 5 then
    return jsonb_build_object('status', 'rate_limited');
  end if;
  update private.step_up_challenges
    set consumed_at = now()
    where session_id = p_session_id and consumed_at is null;
  insert into private.step_up_challenges (user_id, session_id, purpose, assessment_id, code_hash, expires_at)
  values (p_user_id, p_session_id, p_purpose, p_assessment_id, p_code_hash, v_expires)
  returning id into v_id;
  return jsonb_build_object('status', 'ok', 'challenge_id', v_id, 'expires_at', v_expires);
end;
$function$;

REVOKE ALL ON FUNCTION "public"."step_up_email_start"(uuid, uuid, text, uuid, text) FROM PUBLIC, "anon", "authenticated";

REVOKE ALL ON FUNCTION "public"."step_up_email_start"(uuid, uuid, text, uuid, text) FROM "postgres";

GRANT EXECUTE ON FUNCTION "public"."step_up_email_start"(uuid, uuid, text, uuid, text) TO "postgres";

GRANT EXECUTE ON FUNCTION "public"."step_up_email_start"(uuid, uuid, text, uuid, text) TO "service_role";

CREATE OR REPLACE FUNCTION public.step_up_email_verify (
  p_user_id uuid,
  p_session_id uuid,
  p_challenge_id uuid,
  p_code_hash text
)
  RETURNS text
  LANGUAGE plpgsql
  SECURITY DEFINER
  SET search_path TO ''
  AS $function$
declare
  v_challenge private.step_up_challenges%rowtype;
begin
  -- Checks a "Confirm it's you" email code (service role). A try is counted before the code is
  -- compared, in one statement, so parallel guesses queue on the row and can't pass 5 together.
  -- Returns 'ok' (a 10-minute grant now exists for the session), 'wrong', 'too_many' or 'expired'.
  update private.step_up_challenges c
    set attempts = c.attempts + 1
    where c.id = p_challenge_id
      and c.user_id = p_user_id
      and c.session_id = p_session_id
      and c.consumed_at is null
      and c.expires_at > now()
      and c.attempts < 5
    returning c.* into v_challenge;
  if not found then
    if exists (
      select 1 from private.step_up_challenges c
      where c.id = p_challenge_id and c.user_id = p_user_id and c.session_id = p_session_id
        and c.consumed_at is null and c.expires_at > now() and c.attempts >= 5
    ) then
      return 'too_many';
    end if;
    return 'expired';
  end if;
  if v_challenge.code_hash <> p_code_hash then
    return case when v_challenge.attempts >= 5 then 'too_many' else 'wrong' end;
  end if;
  update private.step_up_challenges set consumed_at = now() where id = v_challenge.id and consumed_at is null;
  if not found then
    return 'expired';
  end if;
  insert into private.step_up_grants (user_id, session_id, purpose, assessment_id, method, expires_at)
  values (p_user_id, p_session_id, v_challenge.purpose, v_challenge.assessment_id, 'email', now() + interval '10 minutes');
  return 'ok';
end;
$function$;

REVOKE ALL ON FUNCTION "public"."step_up_email_verify"(uuid, uuid, uuid, text) FROM PUBLIC, "anon", "authenticated";

REVOKE ALL ON FUNCTION "public"."step_up_email_verify"(uuid, uuid, uuid, text) FROM "postgres";

GRANT EXECUTE ON FUNCTION "public"."step_up_email_verify"(uuid, uuid, uuid, text) TO "postgres";

GRANT EXECUTE ON FUNCTION "public"."step_up_email_verify"(uuid, uuid, uuid, text) TO "service_role";

CREATE OR REPLACE FUNCTION public.step_up_grant_active (
  p_user_id uuid,
  p_session_id uuid,
  p_purpose text,
  p_assessment_id uuid
)
  RETURNS boolean
  LANGUAGE sql
  STABLE
  SECURITY DEFINER
  SET search_path TO ''
  AS $function$
  -- Has this session confirmed by email code in the last 10 minutes? (service role)
  -- With p_assessment_id, only a confirmation for that purchase counts.
  select exists (
    select 1 from private.step_up_grants g
    where g.user_id = p_user_id
      and g.session_id = p_session_id
      and g.purpose = p_purpose
      and g.expires_at > now()
      and (p_assessment_id is null or g.assessment_id = p_assessment_id)
  );
$function$;

REVOKE ALL ON FUNCTION "public"."step_up_grant_active"(uuid, uuid, text, uuid) FROM PUBLIC, "anon", "authenticated";

REVOKE ALL ON FUNCTION "public"."step_up_grant_active"(uuid, uuid, text, uuid) FROM "postgres";

GRANT EXECUTE ON FUNCTION "public"."step_up_grant_active"(uuid, uuid, text, uuid) TO "postgres";

GRANT EXECUTE ON FUNCTION "public"."step_up_grant_active"(uuid, uuid, text, uuid) TO "service_role";

