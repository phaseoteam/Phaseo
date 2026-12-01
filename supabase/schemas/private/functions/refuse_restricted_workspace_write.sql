CREATE OR REPLACE FUNCTION private.refuse_restricted_workspace_write()
  RETURNS TRIGGER
  LANGUAGE plpgsql
  SECURITY DEFINER
  SET search_path TO ''
  AS $function$
begin
  -- The database backstop for workspace restricted mode, whichever role or route writes: a
  -- restricted workspace cannot be deleted (staff unrestrict it first), and no key, management
  -- key, provider key, invite or join request can be added to it. Revoking or deleting existing
  -- keys stays allowed.
  if tg_op = 'DELETE' then
    if old.restricted_at is not null then
      raise exception 'workspace_restricted'
        using detail = 'Workspace ' || old.id || ' is restricted and cannot be deleted. Unrestrict it first.';
    end if;
    return old;
  end if;

  if exists (
    select 1 from public.workspaces w
    where w.id = new.workspace_id and w.restricted_at is not null
  ) then
    raise exception 'workspace_restricted'
      using detail = 'Workspace ' || new.workspace_id || ' is restricted, so nothing can be added to ' || tg_table_name || '.';
  end if;
  return new;
end;
$function$;

REVOKE ALL ON FUNCTION "private"."refuse_restricted_workspace_write"() FROM PUBLIC;

REVOKE ALL ON FUNCTION "private"."refuse_restricted_workspace_write"() FROM "postgres";

GRANT EXECUTE ON FUNCTION "private"."refuse_restricted_workspace_write"() TO "postgres";
