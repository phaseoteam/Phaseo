-- phaseo:allow-destructive-migration reason: the only DELETE is inside the body of the new public.revoke_user_sessions, which deletes one of the caller's own auth.sessions rows (or all but the current one) when they sign out from the Sessions page; this migration removes no rows.
-- Sessions page: the browser behind each signed-in session, the list, signing out one session or
-- all others, and a "new sign-in" email for a browser the account has never used.

CREATE TABLE "private"."session_devices" (
  "session_id"     uuid                     NOT NULL,
  "user_id"        uuid                     NOT NULL,
  "device_hash"    text,
  "ua_family"      text,
  "ip_country"     text,
  "city"           text,
  "first_seen_at"  timestamp with time zone NOT NULL DEFAULT now(),
  "last_seen_at"   timestamp with time zone NOT NULL DEFAULT now(),
  CONSTRAINT "session_devices_pkey" PRIMARY KEY (session_id),
  CONSTRAINT "session_devices_session_id_fkey" FOREIGN KEY (session_id) REFERENCES auth.sessions(id) ON DELETE CASCADE,
  CONSTRAINT "session_devices_user_id_fkey" FOREIGN KEY (user_id) REFERENCES auth.users(id) ON DELETE CASCADE,
  CONSTRAINT "session_devices_hash_format" CHECK (((device_hash IS NULL) OR (device_hash ~ '^[0-9a-f]{64}$'::text))),
  CONSTRAINT "session_devices_field_lengths" CHECK (((char_length(COALESCE(ua_family, ''::text)) <= 64) AND (char_length(COALESCE(ip_country, ''::text)) <= 2) AND (char_length(COALESCE(city, ''::text)) <= 80)))
);

CREATE INDEX "session_devices_user_idx" ON "private"."session_devices" USING btree (user_id, last_seen_at DESC);

ALTER TABLE "private"."session_devices"
  ENABLE ROW LEVEL SECURITY;

COMMENT ON TABLE "private"."session_devices" IS 'The browser behind each signed-in Supabase session, as phaseo.app saw it (browser family, IP country and city from Cloudflare, the device hash): Supabase Auth records our servers, not the visitor. Written by public.session_device_seen; read by the Sessions page (public.list_user_sessions). A row goes when its session ends.';

CREATE OR REPLACE FUNCTION public.session_device_seen (
  p_user_id     uuid,
  p_session_id  uuid,
  p_device_hash text,
  p_ua_family   text,
  p_ip_country  text,
  p_city        text,
  p_time_zone   text
)
  RETURNS jsonb
  LANGUAGE plpgsql
  SECURITY DEFINER
  SET search_path TO ''
  AS $function$
declare
  v_session_created timestamp with time zone;
  v_known boolean := true;
  v_history boolean := false;
  v_new boolean := false;
  v_first boolean := false;
  v_country text := case when p_ip_country ~ '^[A-Z][A-Z0-9]$' then p_ip_country end;
begin
  -- Records the browser behind a signed-in session (service role: phaseo.app calls it every few
  -- minutes from a signed-in page), and the account's device history (account_device_seen).
  -- A sign-in from a browser the account has never used, on an account that already had another
  -- one, queues a "new sign-in" email, at most once per session (its first record). Only sessions
  -- started in the last hour count: browsers already signed in when this shipped are not new sign-ins.
  if p_user_id is null or p_session_id is null then
    raise exception using errcode = '22023', message = 'invalid_session';
  end if;
  if p_device_hash is not null and p_device_hash !~ '^[0-9a-f]{64}$' then
    raise exception using errcode = '22023', message = 'invalid_device';
  end if;

  select s.created_at into v_session_created
    from auth.sessions s
    where s.id = p_session_id and s.user_id = p_user_id;
  if not found then
    return jsonb_build_object('recorded', false, 'new_device', false);
  end if;

  if p_device_hash is not null then
    select exists (
      select 1 from private.account_devices d where d.user_id = p_user_id and d.device_hash = p_device_hash
    ) into v_known;
    select exists (
      select 1 from private.account_devices d
      where d.user_id = p_user_id and d.device_hash <> p_device_hash and d.first_seen_at < now() - interval '1 hour'
    ) into v_history;
    v_new := not v_known and v_history and v_session_created > now() - interval '1 hour';
    perform public.account_device_seen(p_user_id, p_device_hash, p_ua_family, v_country, p_time_zone);
  end if;

  insert into private.session_devices (session_id, user_id, device_hash, ua_family, ip_country, city)
  values (p_session_id, p_user_id, p_device_hash, left(nullif(p_ua_family, ''), 64), v_country, left(nullif(trim(coalesce(p_city, '')), ''), 80))
  on conflict (session_id) do nothing;
  v_first := found;
  if not v_first then
    update private.session_devices d
      set device_hash = coalesce(p_device_hash, d.device_hash),
          ua_family = coalesce(left(nullif(p_ua_family, ''), 64), d.ua_family),
          ip_country = coalesce(v_country, d.ip_country),
          city = coalesce(left(nullif(trim(coalesce(p_city, '')), ''), 80), d.city),
          last_seen_at = now()
      where d.session_id = p_session_id;
  end if;
  -- Only a session's first record can email: one session can't send more by changing its device id.
  v_new := v_new and v_first;

  if v_new then
    begin
      insert into public.email_outbox (kind, template, to_email, user_id, payload, dedupe_key)
      select 'security_new_sign_in', 'security_new_sign_in', u.email, u.id,
        jsonb_build_object(
          'device', left(nullif(p_ua_family, ''), 64),
          'country', v_country,
          'city', left(nullif(trim(coalesce(p_city, '')), ''), 80),
          'signed_in_at', v_session_created
        ),
        'new_sign_in:' || p_user_id::text || ':' || p_device_hash
      from auth.users u
      where u.id = p_user_id and nullif(trim(u.email), '') is not null
      on conflict (dedupe_key) do nothing;
    exception when others then
      raise warning '[new-sign-in-email] not queued: %', sqlerrm;
    end;
  end if;

  return jsonb_build_object('recorded', true, 'new_device', v_new);
end;
$function$;

REVOKE ALL ON FUNCTION "public"."session_device_seen"(uuid, uuid, text, text, text, text, text) FROM PUBLIC, "anon", "authenticated";

REVOKE ALL ON FUNCTION "public"."session_device_seen"(uuid, uuid, text, text, text, text, text) FROM "postgres";

GRANT EXECUTE ON FUNCTION "public"."session_device_seen"(uuid, uuid, text, text, text, text, text) TO "postgres";

GRANT EXECUTE ON FUNCTION "public"."session_device_seen"(uuid, uuid, text, text, text, text, text) TO "service_role";

CREATE OR REPLACE FUNCTION public.list_user_sessions (
  p_user_id uuid
)
  RETURNS jsonb
  LANGUAGE sql
  STABLE
  SECURITY DEFINER
  SET search_path TO ''
  AS $function$
  -- The person's signed-in sessions for the Sessions page (service role), most recently active
  -- first, with the browser phaseo.app saw for each. Expired sessions are left out.
  select coalesce(jsonb_agg(row_to_json(x)::jsonb order by x.last_active_at desc nulls last), '[]'::jsonb)
  from (
    select
      s.id,
      s.created_at,
      greatest(
        coalesce(s.refreshed_at at time zone 'UTC', s.updated_at, s.created_at),
        d.last_seen_at
      ) as last_active_at,
      s.aal::text as aal,
      d.ua_family,
      d.ip_country as country,
      d.city
    from auth.sessions s
    left join private.session_devices d on d.session_id = s.id
    where s.user_id = p_user_id
      and (s.not_after is null or s.not_after > now())
  ) x;
$function$;

REVOKE ALL ON FUNCTION "public"."list_user_sessions"(uuid) FROM PUBLIC, "anon", "authenticated";

REVOKE ALL ON FUNCTION "public"."list_user_sessions"(uuid) FROM "postgres";

GRANT EXECUTE ON FUNCTION "public"."list_user_sessions"(uuid) TO "postgres";

GRANT EXECUTE ON FUNCTION "public"."list_user_sessions"(uuid) TO "service_role";

CREATE OR REPLACE FUNCTION public.revoke_user_sessions (
  p_user_id         uuid,
  p_keep_session_id uuid,
  p_session_id      uuid DEFAULT NULL::uuid
)
  RETURNS integer
  LANGUAGE plpgsql
  SECURITY DEFINER
  SET search_path TO ''
  AS $function$
declare
  v_count integer;
begin
  -- Signs the person out of one session (p_session_id) or every session but the one they are
  -- using (p_keep_session_id), from the Sessions page (service role). Deleting a session deletes
  -- its refresh tokens (and its private.session_devices row), so that browser is signed out at its
  -- next refresh at the latest.
  if p_user_id is null or p_keep_session_id is null then
    raise exception using errcode = '22023', message = 'invalid_session';
  end if;
  delete from auth.sessions s
    where s.user_id = p_user_id
      and s.id <> p_keep_session_id
      and (p_session_id is null or s.id = p_session_id);
  get diagnostics v_count = row_count;
  return v_count;
end;
$function$;

REVOKE ALL ON FUNCTION "public"."revoke_user_sessions"(uuid, uuid, uuid) FROM PUBLIC, "anon", "authenticated";

REVOKE ALL ON FUNCTION "public"."revoke_user_sessions"(uuid, uuid, uuid) FROM "postgres";

GRANT EXECUTE ON FUNCTION "public"."revoke_user_sessions"(uuid, uuid, uuid) TO "postgres";

GRANT EXECUTE ON FUNCTION "public"."revoke_user_sessions"(uuid, uuid, uuid) TO "service_role";
