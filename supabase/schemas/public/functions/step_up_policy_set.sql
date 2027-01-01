CREATE OR REPLACE FUNCTION public.step_up_policy_set (
  p_user_id uuid,
  p_workspace_id uuid,
  p_actions text[]
)
  RETURNS text[]
  LANGUAGE plpgsql
  SECURITY DEFINER
  SET search_path TO ''
  AS $function$
declare
  v_actions text[];
begin
  -- Saves the actions every member of the workspace must "Confirm it's you" before (service role).
  -- Only the workspace's owner can.
  if not (
    exists (select 1 from public.workspaces ws where ws.id = p_workspace_id and ws.owner_user_id = p_user_id)
    or exists (
      select 1 from public.workspace_members m
      where m.workspace_id = p_workspace_id and m.user_id = p_user_id and m.role::text = 'owner'
    )
  ) then
    raise exception 'not_owner';
  end if;
  select coalesce(array_agg(distinct a order by a), '{}') into v_actions from unnest(coalesce(p_actions, '{}')) as a;
  insert into private.workspace_step_up_policies (workspace_id, actions, updated_by, updated_at)
  values (p_workspace_id, v_actions, p_user_id, now())
  on conflict (workspace_id) do update
    set actions = excluded.actions, updated_by = excluded.updated_by, updated_at = excluded.updated_at;
  return v_actions;
end;
$function$;

REVOKE ALL ON FUNCTION "public"."step_up_policy_set"(uuid, uuid, text[]) FROM PUBLIC, "anon", "authenticated";

REVOKE ALL ON FUNCTION "public"."step_up_policy_set"(uuid, uuid, text[]) FROM "postgres";

GRANT EXECUTE ON FUNCTION "public"."step_up_policy_set"(uuid, uuid, text[]) TO "postgres";

GRANT EXECUTE ON FUNCTION "public"."step_up_policy_set"(uuid, uuid, text[]) TO "service_role";
