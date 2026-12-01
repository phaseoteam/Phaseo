CREATE OR REPLACE FUNCTION public.set_workspace_restriction (
  p_workspace_id  uuid,
  p_restricted    boolean,
  p_reason        text,
  p_actor_user_id uuid
)
  RETURNS TABLE (
    workspace_id  uuid,
    restricted_at timestamp with time zone,
    changed       boolean
  )
  LANGUAGE plpgsql
  SECURITY DEFINER
  SET search_path TO ''
  AS $function$
declare
  v_current timestamp with time zone;
  v_found boolean;
  v_reason text := nullif(trim(coalesce(p_reason, '')), '');
begin
  if p_workspace_id is null or p_restricted is null then
    raise exception using errcode = '22023', message = 'invalid_restriction';
  end if;
  if v_reason is null or char_length(v_reason) > 500 then
    raise exception using errcode = '22023', message = 'restriction_reason_required';
  end if;

  select true, w.restricted_at into v_found, v_current
  from public.workspaces w
  where w.id = p_workspace_id
  for update;
  if v_found is null then
    raise exception using errcode = 'P0002', message = 'workspace_not_found';
  end if;

  -- Already in the requested state: nothing to record.
  if (v_current is not null) = p_restricted then
    return query select p_workspace_id, v_current, false;
    return;
  end if;

  -- Only the flag changes; nothing in the workspace is removed, so unrestricting restores access.
  -- The publication trigger on restricted_at invalidates the gateway's cached request context.
  update public.workspaces w
  set restricted_at = case when p_restricted then now() else null end
  where w.id = p_workspace_id
  returning w.restricted_at into v_current;

  insert into public.workspace_restriction_events (workspace_id, action, source, reason, actor_user_id)
  values (p_workspace_id, case when p_restricted then 'restricted' else 'unrestricted' end, 'admin', v_reason, p_actor_user_id);

  return query select p_workspace_id, v_current, true;
end;
$function$;

COMMENT ON FUNCTION "public"."set_workspace_restriction"(uuid, boolean, text, uuid) IS 'Staff tool: restrict or unrestrict a workspace and record who did it and why in workspace_restriction_events.';

REVOKE ALL ON FUNCTION "public"."set_workspace_restriction"(uuid, boolean, text, uuid) FROM PUBLIC, "anon", "authenticated";

REVOKE ALL ON FUNCTION "public"."set_workspace_restriction"(uuid, boolean, text, uuid) FROM "postgres";

GRANT EXECUTE ON FUNCTION "public"."set_workspace_restriction"(uuid, boolean, text, uuid) TO "postgres";

GRANT EXECUTE ON FUNCTION "public"."set_workspace_restriction"(uuid, boolean, text, uuid) TO "service_role";
