CREATE OR REPLACE FUNCTION public.key_spike_protection_get (
  p_workspace_id uuid,
  p_now          timestamp with time zone DEFAULT now()
)
  RETURNS jsonb
  LANGUAGE sql
  STABLE
  SECURITY DEFINER
  SET search_path TO ''
  AS $function$
  -- The workspace's spike protection setting and its alerts and pauses from the last 30 days
  -- (service role; the Key Security page).
  select jsonb_build_object(
    'mode', coalesce((select s.mode from private.key_spike_settings s where s.workspace_id = p_workspace_id), 'pause'),
    'events', coalesce((
      select jsonb_agg(jsonb_build_object(
          'id', e.id,
          'key_id', e.key_id,
          'key_name', k.name,
          'key_prefix', k.prefix,
          'key_status', k.status,
          'action', e.action,
          'recent_nanos', e.recent_nanos,
          'baseline_nanos', e.baseline_nanos,
          'fired_at', e.fired_at
        ) order by e.fired_at desc)
      from (
        select * from private.key_spike_events e
        where e.workspace_id = p_workspace_id and e.fired_at > p_now - interval '30 days'
        order by e.fired_at desc
        limit 20
      ) e
      join public.keys k on k.id = e.key_id
    ), '[]'::jsonb)
  );
$function$;

REVOKE ALL ON FUNCTION "public"."key_spike_protection_get"(uuid, timestamp with time zone) FROM PUBLIC, "anon", "authenticated";

REVOKE ALL ON FUNCTION "public"."key_spike_protection_get"(uuid, timestamp with time zone) FROM "postgres";

GRANT EXECUTE ON FUNCTION "public"."key_spike_protection_get"(uuid, timestamp with time zone) TO "postgres";

GRANT EXECUTE ON FUNCTION "public"."key_spike_protection_get"(uuid, timestamp with time zone) TO "service_role";
