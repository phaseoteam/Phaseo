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
