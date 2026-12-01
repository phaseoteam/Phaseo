CREATE OR REPLACE FUNCTION private.blocked_signup_domain (
  p_email text
)
  RETURNS text
  LANGUAGE sql
  STABLE
  SECURITY DEFINER
  SET search_path TO ''
  AS $function$
  -- The enabled blocklist entry matching the email's domain or a parent of it, or null.
  select b.domain
  from public.signup_domain_blocklist b
  where b.enabled
    and position('@' in coalesce(p_email, '')) > 0
    and (
      lower(split_part(p_email, '@', 2)) = b.domain
      or right(lower(split_part(p_email, '@', 2)), char_length(b.domain) + 1) = '.' || b.domain
    )
  order by char_length(b.domain) desc
  limit 1;
$function$;

REVOKE ALL ON FUNCTION "private"."blocked_signup_domain"(text) FROM PUBLIC;

REVOKE ALL ON FUNCTION "private"."blocked_signup_domain"(text) FROM "postgres";

GRANT EXECUTE ON FUNCTION "private"."blocked_signup_domain"(text) TO "postgres";

GRANT EXECUTE ON FUNCTION "private"."blocked_signup_domain"(text) TO "service_role";
