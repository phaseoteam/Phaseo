CREATE OR REPLACE FUNCTION public.admin_list_workspace_restrictions (
  p_query text DEFAULT NULL::text,
  p_limit integer DEFAULT 50
)
  RETURNS TABLE (
    workspace_id    uuid,
    workspace_name  text,
    owner_user_id   uuid,
    owner_email     text,
    created_at      timestamp with time zone,
    restricted_at   timestamp with time zone,
    last_action     text,
    last_source     text,
    last_reason     text,
    last_actor_id   uuid,
    last_changed_at timestamp with time zone
  )
  LANGUAGE sql
  STABLE
  SECURITY DEFINER
  SET search_path TO ''
  AS $function$
  -- No query: restricted workspaces, newest first. A query is a workspace id, an owner email
  -- or an email domain ("@example.com"), and matches restricted and unrestricted workspaces.
  with q as (
    select nullif(lower(trim(coalesce(p_query, ''))), '') as term
  )
  select
    w.id,
    w.name,
    w.owner_user_id,
    u.email::text,
    w.created_at,
    w.restricted_at,
    e.action,
    e.source,
    e.reason,
    e.actor_user_id,
    e.created_at
  from public.workspaces w
  cross join q
  left join auth.users u on u.id = w.owner_user_id
  left join lateral (
    select ev.action, ev.source, ev.reason, ev.actor_user_id, ev.created_at
    from public.workspace_restriction_events ev
    where ev.workspace_id = w.id
    order by ev.created_at desc
    limit 1
  ) e on true
  where case
    when q.term is null then w.restricted_at is not null
    when q.term ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then w.id = q.term::uuid
    when left(q.term, 1) = '@' then right(lower(u.email), char_length(q.term)) = q.term
    else lower(u.email) = q.term
  end
  order by coalesce(w.restricted_at, w.created_at) desc, w.id
  limit greatest(1, least(coalesce(p_limit, 50), 200));
$function$;

COMMENT ON FUNCTION "public"."admin_list_workspace_restrictions"(text, integer) IS 'Staff tool: restricted workspaces, or workspaces matching a workspace id, owner email or @domain, with their latest restriction event.';

REVOKE ALL ON FUNCTION "public"."admin_list_workspace_restrictions"(text, integer) FROM PUBLIC, "anon", "authenticated";

REVOKE ALL ON FUNCTION "public"."admin_list_workspace_restrictions"(text, integer) FROM "postgres";

GRANT EXECUTE ON FUNCTION "public"."admin_list_workspace_restrictions"(text, integer) TO "postgres";

GRANT EXECUTE ON FUNCTION "public"."admin_list_workspace_restrictions"(text, integer) TO "service_role";
