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
