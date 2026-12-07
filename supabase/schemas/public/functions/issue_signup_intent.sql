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
