CREATE OR REPLACE FUNCTION public.step_up_required (
  p_user_id uuid,
  p_workspace_id uuid,
  p_action text
)
  RETURNS boolean
  LANGUAGE sql
  STABLE
  SECURITY DEFINER
  SET search_path TO ''
  AS $function$
  -- Must this person "Confirm it's you" before this action, by their own choice or the
  -- workspace's policy? (service role) For 'purchases', true means every purchase.
  select exists (
    select 1 from private.step_up_preferences p where p.user_id = p_user_id and p_action = any (p.actions)
  ) or exists (
    select 1 from private.workspace_step_up_policies w where w.workspace_id = p_workspace_id and p_action = any (w.actions)
  );
$function$;

REVOKE ALL ON FUNCTION "public"."step_up_required"(uuid, uuid, text) FROM PUBLIC, "anon", "authenticated";

REVOKE ALL ON FUNCTION "public"."step_up_required"(uuid, uuid, text) FROM "postgres";

GRANT EXECUTE ON FUNCTION "public"."step_up_required"(uuid, uuid, text) TO "postgres";

GRANT EXECUTE ON FUNCTION "public"."step_up_required"(uuid, uuid, text) TO "service_role";
