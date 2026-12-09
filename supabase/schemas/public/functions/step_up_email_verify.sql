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
