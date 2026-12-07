-- Email-and-password sign-ups only through the phaseo.app form.
-- On 2026-12-05/06 a script signed up directly against the public Auth API (skipping the web app),
-- including addresses on blocklisted and our own domains, then scanned PostgREST for secrets.
-- The sign-up form now checks Turnstile and issues a short-lived pass; the before-user-created
-- auth hook refuses email sign-ups without one, and refuses blocklisted domains on every provider.
-- The hook takes effect once it is enabled under Authentication > Hooks (Postgres function
-- public.hook_before_user_created); until then these objects are inert.

CREATE TABLE "private"."signup_intents" (
  "email"      text                     NOT NULL,
  "issued_at"  timestamp with time zone NOT NULL DEFAULT now(),
  "expires_at" timestamp with time zone NOT NULL,
  "used_at"    timestamp with time zone,
  CONSTRAINT "signup_intents_email_format" CHECK (((email = lower(email)) AND (char_length(email) <= 320) AND ("position"(email, '@'::text) > 1))),
  CONSTRAINT "signup_intents_pkey" PRIMARY KEY (email)
);

ALTER TABLE "private"."signup_intents"
  ENABLE ROW LEVEL SECURITY;

COMMENT ON TABLE "private"."signup_intents" IS 'Short-lived passes for email-and-password sign-ups. The phaseo.app sign-up form issues one after its Turnstile check (public.issue_signup_intent); the before-user-created auth hook uses it up. One row per address, overwritten by the next pass.';

CREATE OR REPLACE FUNCTION public.issue_signup_intent (
  p_email text
)
  RETURNS timestamp with time zone
  LANGUAGE plpgsql
  SECURITY DEFINER
  SET search_path TO ''
  AS $function$
declare
  v_email text := lower(trim(coalesce(p_email, '')));
  v_expires_at timestamp with time zone := now() + interval '15 minutes';
begin
  -- Called by the phaseo.app sign-up form (service role) once its Turnstile check passes, just
  -- before it asks Supabase Auth to create the account. public.hook_before_user_created refuses
  -- an email-and-password sign-up without an unused, unexpired pass for the address.
  if v_email = '' or position('@' in v_email) < 2 or char_length(v_email) > 320 then
    raise exception using errcode = '22023', message = 'invalid_email';
  end if;

  insert into private.signup_intents (email, issued_at, expires_at, used_at)
  values (v_email, now(), v_expires_at, null)
  on conflict (email) do update
    set issued_at = excluded.issued_at,
        expires_at = excluded.expires_at,
        used_at = null;

  return v_expires_at;
end;
$function$;

REVOKE ALL ON FUNCTION "public"."issue_signup_intent"(text) FROM PUBLIC, "anon", "authenticated";

REVOKE ALL ON FUNCTION "public"."issue_signup_intent"(text) FROM "postgres";

GRANT EXECUTE ON FUNCTION "public"."issue_signup_intent"(text) TO "postgres";

GRANT EXECUTE ON FUNCTION "public"."issue_signup_intent"(text) TO "service_role";

CREATE OR REPLACE FUNCTION public.hook_before_user_created (
  event jsonb
)
  RETURNS jsonb
  LANGUAGE plpgsql
  SECURITY DEFINER
  SET search_path TO ''
  AS $function$
declare
  v_user jsonb := coalesce(event -> 'user', '{}'::jsonb);
  v_email text := lower(trim(coalesce(v_user ->> 'email', '')));
  v_provider text := coalesce(v_user -> 'app_metadata' ->> 'provider', '');
begin
  -- Supabase Auth's before-user-created hook (Authentication > Hooks), run as supabase_auth_admin
  -- before every new user: email sign-up, OAuth, SSO, anonymous and the admin API. An error
  -- object refuses the sign-up; '{}' lets it through.
  if coalesce(v_user ->> 'is_anonymous', 'false') = 'true' then
    return jsonb_build_object('error', jsonb_build_object('http_code', 403, 'message', 'Anonymous sign-ins are not available.'));
  end if;

  if v_email <> '' and private.blocked_signup_domain(v_email) is not null then
    return jsonb_build_object('error', jsonb_build_object('http_code', 403, 'message', 'Sign-ups from this email domain are not allowed.'));
  end if;

  -- Email-and-password accounts are only created through the phaseo.app sign-up form, which
  -- checks Turnstile and then issues a pass (public.issue_signup_intent). A direct call to the
  -- Auth API has none. Staff creating an email user by hand issue a pass for the address first.
  if v_provider = 'email' then
    update private.signup_intents si
    set used_at = now()
    where si.email = v_email
      and si.used_at is null
      and si.expires_at > now();
    if not found then
      return jsonb_build_object('error', jsonb_build_object('http_code', 403, 'message', 'Create your account at https://phaseo.app/sign-up.'));
    end if;
  end if;

  return '{}'::jsonb;
end;
$function$;

REVOKE ALL ON FUNCTION "public"."hook_before_user_created"(jsonb) FROM PUBLIC, "anon", "authenticated", "service_role";

REVOKE ALL ON FUNCTION "public"."hook_before_user_created"(jsonb) FROM "postgres";

GRANT EXECUTE ON FUNCTION "public"."hook_before_user_created"(jsonb) TO "postgres";

GRANT EXECUTE ON FUNCTION "public"."hook_before_user_created"(jsonb) TO "supabase_auth_admin";
