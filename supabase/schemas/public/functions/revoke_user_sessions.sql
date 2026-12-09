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
  -- its refresh tokens, so that browser is signed out at its next refresh at the latest.
  if p_user_id is null or p_keep_session_id is null then
    raise exception using errcode = '22023', message = 'invalid_session';
  end if;
  delete from auth.sessions s
    where s.user_id = p_user_id
      and s.id <> p_keep_session_id
      and (p_session_id is null or s.id = p_session_id);
  get diagnostics v_count = row_count;
  delete from private.session_devices d
    where d.user_id = p_user_id
      and not exists (select 1 from auth.sessions s where s.id = d.session_id);
  return v_count;
end;
$function$;

REVOKE ALL ON FUNCTION "public"."revoke_user_sessions"(uuid, uuid, uuid) FROM PUBLIC, "anon", "authenticated";

REVOKE ALL ON FUNCTION "public"."revoke_user_sessions"(uuid, uuid, uuid) FROM "postgres";

GRANT EXECUTE ON FUNCTION "public"."revoke_user_sessions"(uuid, uuid, uuid) TO "postgres";

GRANT EXECUTE ON FUNCTION "public"."revoke_user_sessions"(uuid, uuid, uuid) TO "service_role";
