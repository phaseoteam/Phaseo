CREATE OR REPLACE FUNCTION private.record_key_resumed ()
  RETURNS trigger
  LANGUAGE plpgsql
  SECURITY DEFINER
  SET search_path TO ''
  AS $function$
begin
  -- A paused key turned back on: note when, for spike protection's 24-hour grace. Runs in the
  -- same statement as the change, however the key was turned back on.
  insert into private.key_resumes as r (key_id, resumed_at)
  values (new.id, now())
  on conflict (key_id) do update set resumed_at = excluded.resumed_at;
  return null;
end;
$function$;

REVOKE ALL ON FUNCTION "private"."record_key_resumed"() FROM PUBLIC, "anon", "authenticated", "service_role";

REVOKE ALL ON FUNCTION "private"."record_key_resumed"() FROM "postgres";

GRANT EXECUTE ON FUNCTION "private"."record_key_resumed"() TO "postgres";
