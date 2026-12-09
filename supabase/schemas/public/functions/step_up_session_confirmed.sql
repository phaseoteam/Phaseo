CREATE OR REPLACE FUNCTION public.step_up_session_confirmed ()
  RETURNS boolean
  LANGUAGE sql
  STABLE
  SECURITY DEFINER
  SET search_path TO ''
  AS $function$
  -- Has the calling session confirmed it's them in the last 10 minutes? For checks inside
  -- functions a signed-in person can call directly; the same rule as the web API's
  -- stepUpConfirmed. Accounts whose authenticators are all at least a day old confirm with one
  -- (a code in the session token's sign-in methods); others, including any that added one in the
  -- last day, with an emailed code's grant for this session.
  with app as (
    select exists (
        select 1 from auth.mfa_factors f
        where f.user_id = auth.uid() and f.factor_type = 'totp' and f.status = 'verified'
      ) and not exists (
        select 1 from auth.mfa_factors f
        where f.user_id = auth.uid() and f.factor_type = 'totp' and f.status = 'verified'
          and f.created_at > now() - interval '24 hours'
      ) as confirms
  )
  select case when (select confirms from app) then
    coalesce((
      select max((e.value->>'timestamp')::bigint)
        from jsonb_array_elements(
          case when jsonb_typeof(auth.jwt()->'amr') = 'array' then auth.jwt()->'amr' else '[]'::jsonb end
        ) e
        where e.value->>'method' = 'totp'
    ) between extract(epoch from now())::bigint - 600 and extract(epoch from now())::bigint + 60, false)
  else
    exists (
      select 1 from private.step_up_grants g
      where g.user_id = auth.uid()
        and g.session_id = nullif(auth.jwt()->>'session_id', '')::uuid
        and g.purpose = 'action'
        and g.expires_at > now()
    )
  end;
$function$;

REVOKE ALL ON FUNCTION "public"."step_up_session_confirmed"() FROM PUBLIC, "anon", "authenticated";

REVOKE ALL ON FUNCTION "public"."step_up_session_confirmed"() FROM "postgres";

GRANT EXECUTE ON FUNCTION "public"."step_up_session_confirmed"() TO "postgres";

GRANT EXECUTE ON FUNCTION "public"."step_up_session_confirmed"() TO "service_role";
