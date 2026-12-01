CREATE OR REPLACE FUNCTION private.apply_workspace_signup_restriction()
  RETURNS TRIGGER
  LANGUAGE plpgsql
  SECURITY DEFINER
  SET search_path TO ''
  AS $function$
declare
  v_email text;
  v_domain text;
  v_reason text;
begin
  -- Runs BEFORE INSERT on public.workspaces, so every creation path (sign-up provisioning,
  -- new teams, provider enrolment) is covered in the same transaction as the insert.
  if new.restricted_at is not null or new.owner_user_id is null then
    return new;
  end if;

  select u.email into v_email from auth.users u where u.id = new.owner_user_id;
  v_domain := private.blocked_signup_domain(v_email);
  if v_domain is not null then
    v_reason := 'Owner email domain is on the sign-up blocklist (' || v_domain || ')';
  elsif exists (
    select 1 from public.workspaces w
    where w.owner_user_id = new.owner_user_id and w.restricted_at is not null
  ) then
    -- Otherwise a restricted owner could start over in a fresh workspace.
    v_reason := 'Owner already owns a restricted workspace';
  else
    return new;
  end if;

  new.restricted_at := now();
  insert into public.workspace_restriction_events (workspace_id, action, source, reason, actor_user_id)
  values (new.id, 'restricted', 'automatic', v_reason, null);
  return new;
end;
$function$;

REVOKE ALL ON FUNCTION "private"."apply_workspace_signup_restriction"() FROM PUBLIC;

REVOKE ALL ON FUNCTION "private"."apply_workspace_signup_restriction"() FROM "postgres";

GRANT EXECUTE ON FUNCTION "private"."apply_workspace_signup_restriction"() TO "postgres";
