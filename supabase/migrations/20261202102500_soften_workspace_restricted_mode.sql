SET LOCAL lock_timeout = '10s';

-- Workspace restricted mode becomes a denylist (see apps/web-api/src/auth/restrictedWorkspace.ts and
-- RESTRICTED_BLOCKED_ROUTES in apps/api/src/pipeline/before/guards.ts). A restricted workspace may now create,
-- change and delete its API keys, management keys and BYOK keys; the gateway still refuses every request from its
-- keys (private.gateway_context_access). So the database backstop no longer refuses those inserts and moves.
-- Kept: the triggers on workspace_invites and workspace_join_requests (no new members while under review) and the
-- BEFORE DELETE trigger on workspaces (a workspace under review is kept until staff unrestrict it).
-- Dropping a trigger removes no rows.
DROP TRIGGER IF EXISTS refuse_restricted_workspace_insert ON public.keys;
DROP TRIGGER IF EXISTS refuse_restricted_workspace_move ON public.keys;
DROP TRIGGER IF EXISTS refuse_restricted_workspace_insert ON public.management_keys;
DROP TRIGGER IF EXISTS refuse_restricted_workspace_move ON public.management_keys;
DROP TRIGGER IF EXISTS refuse_restricted_workspace_insert ON public.byok_keys;
DROP TRIGGER IF EXISTS refuse_restricted_workspace_move ON public.byok_keys;

-- Same body; the comment now describes what the backstop still guards.
CREATE OR REPLACE FUNCTION private.refuse_restricted_workspace_write()
  RETURNS TRIGGER
  LANGUAGE plpgsql
  SECURITY DEFINER
  SET search_path TO ''
  AS $function$
declare
  v_restricted_at timestamp with time zone;
begin
  -- The database backstop for workspace restricted mode, whichever role or route writes: a
  -- restricted workspace cannot be deleted (staff unrestrict it first), and no invite or join
  -- request can be added to it, whether inserted or moved in from another workspace (UPDATE OF
  -- workspace_id). Keys, management keys and provider keys are no longer guarded here: a
  -- restricted workspace may manage them, and the gateway refuses its keys anyway.
  if tg_op = 'DELETE' then
    if old.restricted_at is not null then
      raise exception 'workspace_restricted'
        using detail = 'Workspace ' || old.id || ' is restricted and cannot be deleted. Unrestrict it first.';
    end if;
    return old;
  end if;

  if tg_op = 'UPDATE' and new.workspace_id is not distinct from old.workspace_id then
    return new;
  end if;

  -- FOR KEY SHARE waits for public.set_workspace_restriction's FOR UPDATE lock on the row, then
  -- reads the committed flag, so a write racing a restriction cannot commit after it unseen.
  select w.restricted_at into v_restricted_at
  from public.workspaces w
  where w.id = new.workspace_id
  for key share;
  if v_restricted_at is not null then
    raise exception 'workspace_restricted'
      using detail = 'Workspace ' || new.workspace_id || ' is restricted, so nothing can be added to ' || tg_table_name || '.';
  end if;
  return new;
end;
$function$;

REVOKE ALL ON FUNCTION "private"."refuse_restricted_workspace_write"() FROM PUBLIC;

REVOKE ALL ON FUNCTION "private"."refuse_restricted_workspace_write"() FROM "postgres";

GRANT EXECUTE ON FUNCTION "private"."refuse_restricted_workspace_write"() TO "postgres";
