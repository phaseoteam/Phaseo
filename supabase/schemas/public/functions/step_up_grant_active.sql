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
