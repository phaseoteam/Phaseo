CREATE OR REPLACE FUNCTION public.key_spike_protection_set (
  p_workspace_id uuid,
  p_mode         text,
  p_actor_id     uuid
)
  RETURNS text
  LANGUAGE plpgsql
  SECURITY DEFINER
  SET search_path TO ''
  AS $function$
begin
  -- Sets a workspace's spike protection (service role; the web API checks the caller is an owner
  -- or admin) and records the change in the audit log.
  if p_mode not in ('pause', 'alert', 'off') then
    raise exception using errcode = '22023', message = 'invalid_mode';
  end if;
  insert into private.key_spike_settings as s (workspace_id, mode, updated_by, updated_at)
  values (p_workspace_id, p_mode, p_actor_id, now())
  on conflict (workspace_id) do update set mode = excluded.mode, updated_by = excluded.updated_by, updated_at = now();
  insert into public.workspace_audit_events (workspace_id, actor_user_id, action, target_type, target_id, metadata)
  values (p_workspace_id, p_actor_id, 'key_spike_protection.updated', 'workspace', p_workspace_id::text, jsonb_build_object('mode', p_mode));
  return p_mode;
end;
$function$;

REVOKE ALL ON FUNCTION "public"."key_spike_protection_set"(uuid, text, uuid) FROM PUBLIC, "anon", "authenticated";

REVOKE ALL ON FUNCTION "public"."key_spike_protection_set"(uuid, text, uuid) FROM "postgres";

GRANT EXECUTE ON FUNCTION "public"."key_spike_protection_set"(uuid, text, uuid) TO "postgres";

GRANT EXECUTE ON FUNCTION "public"."key_spike_protection_set"(uuid, text, uuid) TO "service_role";
