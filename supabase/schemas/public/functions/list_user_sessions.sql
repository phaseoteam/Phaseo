CREATE OR REPLACE FUNCTION public.list_user_sessions (
  p_user_id uuid
)
  RETURNS jsonb
  LANGUAGE sql
  STABLE
  SECURITY DEFINER
  SET search_path TO ''
  AS $function$
  -- The person's signed-in sessions for the Sessions page (service role), most recently active
  -- first, with the browser phaseo.app saw for each. Expired sessions are left out.
  select coalesce(jsonb_agg(row_to_json(x)::jsonb order by x.last_active_at desc nulls last), '[]'::jsonb)
  from (
    select
      s.id,
      s.created_at,
      greatest(
        coalesce(s.refreshed_at at time zone 'UTC', s.updated_at, s.created_at),
        d.last_seen_at
      ) as last_active_at,
      s.aal::text as aal,
      d.ua_family,
      d.ip_country as country,
      d.city
    from auth.sessions s
    left join private.session_devices d on d.session_id = s.id
    where s.user_id = p_user_id
      and (s.not_after is null or s.not_after > now())
    order by 3 desc nulls last
    limit 50
  ) x;
$function$;

REVOKE ALL ON FUNCTION "public"."list_user_sessions"(uuid) FROM PUBLIC, "anon", "authenticated";

REVOKE ALL ON FUNCTION "public"."list_user_sessions"(uuid) FROM "postgres";

GRANT EXECUTE ON FUNCTION "public"."list_user_sessions"(uuid) TO "postgres";

GRANT EXECUTE ON FUNCTION "public"."list_user_sessions"(uuid) TO "service_role";
