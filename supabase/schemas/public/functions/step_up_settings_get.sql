CREATE OR REPLACE FUNCTION public.step_up_settings_get (
  p_user_id uuid,
  p_workspace_id uuid
)
  RETURNS jsonb
  LANGUAGE sql
  STABLE
  SECURITY DEFINER
  SET search_path TO ''
  AS $function$
  -- The person's own "Confirm it's you" choices and the workspace's policy (service role).
  select jsonb_build_object(
    'personal', coalesce((select to_jsonb(p.actions) from private.step_up_preferences p where p.user_id = p_user_id), '[]'::jsonb),
    'workspace', coalesce((select to_jsonb(w.actions) from private.workspace_step_up_policies w where w.workspace_id = p_workspace_id), '[]'::jsonb),
    'is_owner', exists (
      select 1 from public.workspaces ws where ws.id = p_workspace_id and ws.owner_user_id = p_user_id
    ) or exists (
      select 1 from public.workspace_members m
      where m.workspace_id = p_workspace_id and m.user_id = p_user_id and m.role::text = 'owner'
    )
  );
$function$;

REVOKE ALL ON FUNCTION "public"."step_up_settings_get"(uuid, uuid) FROM PUBLIC, "anon", "authenticated";

REVOKE ALL ON FUNCTION "public"."step_up_settings_get"(uuid, uuid) FROM "postgres";

GRANT EXECUTE ON FUNCTION "public"."step_up_settings_get"(uuid, uuid) TO "postgres";

GRANT EXECUTE ON FUNCTION "public"."step_up_settings_get"(uuid, uuid) TO "service_role";
