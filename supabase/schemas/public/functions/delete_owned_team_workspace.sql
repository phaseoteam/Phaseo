CREATE OR REPLACE FUNCTION public.delete_owned_team_workspace (
  p_workspace_id uuid,
  p_user_id      uuid
)
  RETURNS text
  LANGUAGE plpgsql
  SECURITY DEFINER
  SET search_path TO ''
  AS $function$
declare
  v_default_workspace_id uuid;
  v_owner_user_id uuid;
  v_restricted_at timestamp with time zone;
  v_balance_nanos bigint;
  v_reserved_nanos bigint;
begin
  -- Deletes a team the caller owns, its members, invites and join requests, in one transaction.
  -- Returns 'deleted', or why not: 'personal_workspace', 'not_found', 'owner_required',
  -- 'workspace_restricted' or 'workspace_has_outstanding_balance' (nothing changes then).
  if p_workspace_id is null or p_user_id is null then
    raise exception using errcode = '22023', message = 'invalid_workspace_delete';
  end if;

  select u.default_workspace_id into v_default_workspace_id
  from public.users u
  where u.user_id = p_user_id;
  if v_default_workspace_id = p_workspace_id then
    return 'personal_workspace';
  end if;

  -- The same row lock public.set_workspace_restriction takes: a restriction either commits
  -- before this check or waits until the delete has committed or rolled back as a whole.
  select w.owner_user_id, w.restricted_at into v_owner_user_id, v_restricted_at
  from public.workspaces w
  where w.id = p_workspace_id
  for update;
  if not found then
    return 'not_found';
  end if;
  if v_owner_user_id is distinct from p_user_id then
    return 'owner_required';
  end if;
  if v_restricted_at is not null then
    return 'workspace_restricted';
  end if;

  -- A workspace that owes money or has credits on hold is kept until the balance is settled.
  select wl.balance_nanos, wl.reserved_nanos into v_balance_nanos, v_reserved_nanos
  from public.wallets wl
  where wl.workspace_id = p_workspace_id;
  if coalesce(v_balance_nanos, 0) < 0 or coalesce(v_reserved_nanos, 0) > 0 then
    return 'workspace_has_outstanding_balance';
  end if;

  delete from public.workspace_members wm where wm.workspace_id = p_workspace_id;
  delete from public.workspace_invites wi where wi.workspace_id = p_workspace_id;
  delete from public.workspace_join_requests wj where wj.workspace_id = p_workspace_id;
  delete from public.workspaces w where w.id = p_workspace_id;
  return 'deleted';
end;
$function$;

COMMENT ON FUNCTION "public"."delete_owned_team_workspace"(uuid, uuid) IS 'Deletes a team workspace the given user owns, with its members, invites and join requests, in one transaction under the workspace row lock. Refuses personal, restricted and owing workspaces. Service role only (web-api checks the session).';

REVOKE ALL ON FUNCTION "public"."delete_owned_team_workspace"(uuid, uuid) FROM PUBLIC, "anon", "authenticated";

REVOKE ALL ON FUNCTION "public"."delete_owned_team_workspace"(uuid, uuid) FROM "postgres";

GRANT EXECUTE ON FUNCTION "public"."delete_owned_team_workspace"(uuid, uuid) TO "postgres";

GRANT EXECUTE ON FUNCTION "public"."delete_owned_team_workspace"(uuid, uuid) TO "service_role";
