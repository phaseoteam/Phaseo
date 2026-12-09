-- Spike protection for API keys: alert when a key spends far more than usual in an hour, and pause
-- it at a much bigger spike (on by default; a workspace can choose alert only or off).

CREATE TABLE "private"."key_spike_settings" (
  "workspace_id" uuid                     NOT NULL,
  "mode"         text                     NOT NULL DEFAULT 'pause'::text,
  "updated_by"   uuid,
  "updated_at"   timestamp with time zone NOT NULL DEFAULT now(),
  CONSTRAINT "key_spike_settings_pkey" PRIMARY KEY (workspace_id),
  CONSTRAINT "key_spike_settings_workspace_id_fkey" FOREIGN KEY (workspace_id) REFERENCES public.workspaces(id) ON DELETE CASCADE,
  CONSTRAINT "key_spike_settings_mode_check" CHECK ((mode = ANY (ARRAY['pause'::text, 'alert'::text, 'off'::text])))
);

ALTER TABLE "private"."key_spike_settings"
  ENABLE ROW LEVEL SECURITY;

COMMENT ON TABLE "private"."key_spike_settings" IS 'Spike protection for a workspace''s API keys (public.sweep_key_spikes): pause (alert, and pause a key at a much bigger spike; the default, also with no row), alert (alert only) or off.';

CREATE TABLE "private"."key_spike_events" (
  "id"             uuid                     NOT NULL DEFAULT gen_random_uuid(),
  "workspace_id"   uuid                     NOT NULL,
  "key_id"         uuid                     NOT NULL,
  "action"         text                     NOT NULL,
  "recent_nanos"   bigint                   NOT NULL,
  "baseline_nanos" bigint                   NOT NULL,
  "fired_at"       timestamp with time zone NOT NULL DEFAULT now(),
  CONSTRAINT "key_spike_events_pkey" PRIMARY KEY (id),
  CONSTRAINT "key_spike_events_workspace_id_fkey" FOREIGN KEY (workspace_id) REFERENCES public.workspaces(id) ON DELETE CASCADE,
  CONSTRAINT "key_spike_events_key_id_fkey" FOREIGN KEY (key_id) REFERENCES public.keys(id) ON DELETE CASCADE,
  CONSTRAINT "key_spike_events_action_check" CHECK ((action = ANY (ARRAY['alert'::text, 'paused'::text])))
);

CREATE INDEX "key_spike_events_key_fired_idx" ON "private"."key_spike_events" USING btree (key_id, fired_at DESC);

CREATE INDEX "key_spike_events_workspace_fired_idx" ON "private"."key_spike_events" USING btree (workspace_id, fired_at DESC);

ALTER TABLE "private"."key_spike_events"
  ENABLE ROW LEVEL SECURITY;

COMMENT ON TABLE "private"."key_spike_events" IS 'Each time spike protection alerted about or paused an API key: spend in the last hour against its usual hourly spend over the week before.';

CREATE OR REPLACE FUNCTION public.sweep_key_spikes (
  p_now timestamp with time zone DEFAULT now()
)
  RETURNS jsonb
  LANGUAGE plpgsql
  SECURITY DEFINER
  SET search_path TO ''
  AS $function$
declare
  v_candidate record;
  v_event_id uuid;
  v_alerts integer := 0;
  v_paused jsonb := '[]'::jsonb;
  v_action text;
begin
  -- Spike protection for API keys (service role; the gateway's scheduled job, every 5 minutes).
  -- A key's spend over the last hour is compared with its usual hourly spend: the average over
  -- the 7 days before that hour.
  --   * Alert: at least 5x usual and at least $20 in the hour. Owners and admins are emailed;
  --     again at most every 6 hours per key.
  --   * Pause: in workspaces set to pause (the default), at least 10x usual and at least $100 in
  --     the hour, on a key older than a day. The key is paused (the gateway refuses it until
  --     someone turns it back on), the change is audited, and owners and admins are emailed.
  --     A key someone turned back on after a pause is only alerted about for 24 hours.
  -- Only dashboard keys are watched: not app or CLI sign-ins, workload keys or Phaseo's own
  -- chat and Slack keys.
  for v_candidate in
    with recent as (
      select u.key_id, u.workspace_id, sum(u.cost_nanos)::bigint as recent_nanos
      from public.v2_private_usage_15m u
      where u.key_id is not null
        and u.bucket_start >= p_now - interval '1 hour'
        and u.bucket_start < p_now
      group by u.key_id, u.workspace_id
      having sum(u.cost_nanos) >= 20000000000
    )
    select
      r.key_id,
      r.workspace_id,
      r.recent_nanos,
      k.name,
      k.prefix,
      k.created_at as key_created_at,
      coalesce((
        select sum(b.cost_nanos) from public.v2_private_usage_15m b
        where b.key_id = r.key_id
          and b.bucket_start >= p_now - interval '169 hours'
          and b.bucket_start < p_now - interval '1 hour'
      ), 0)::bigint / 168 as baseline_nanos,
      coalesce(s.mode, 'pause') as mode
    from recent r
    join public.keys k on k.id = r.key_id and k.workspace_id = r.workspace_id
    left join private.key_spike_settings s on s.workspace_id = r.workspace_id
    where k.status = 'active'
      and k.key_kind = 'standard'
      and k.name not in ('__chat_route_managed_key__', '__slack_agent_managed_key__')
      and coalesce(s.mode, 'pause') <> 'off'
  loop
    if v_candidate.recent_nanos < 5 * v_candidate.baseline_nanos then
      continue;
    end if;

    v_action := null;
    if v_candidate.mode = 'pause'
      and v_candidate.recent_nanos >= 10 * v_candidate.baseline_nanos
      and v_candidate.recent_nanos >= 100000000000
      and v_candidate.key_created_at < p_now - interval '1 day'
      and not exists (
        select 1 from private.key_spike_events e
        where e.key_id = v_candidate.key_id and e.action = 'paused' and e.fired_at > p_now - interval '24 hours'
      ) then
      v_action := 'paused';
    elsif not exists (
        select 1 from private.key_spike_events e
        where e.key_id = v_candidate.key_id and e.fired_at > p_now - interval '6 hours'
      ) then
      v_action := 'alert';
    end if;
    if v_action is null then
      continue;
    end if;

    if v_action = 'paused' then
      update public.keys set status = 'paused' where id = v_candidate.key_id and status = 'active';
      if not found then
        continue;
      end if;
      insert into public.workspace_audit_events (workspace_id, actor_user_id, action, target_type, target_id, target_name, metadata)
      values (
        v_candidate.workspace_id, null, 'api_key.paused', 'api_key', v_candidate.key_id::text, left(v_candidate.name, 200),
        jsonb_build_object('source', 'spike_protection', 'recent_nanos', v_candidate.recent_nanos, 'baseline_nanos', v_candidate.baseline_nanos, 'prefix', v_candidate.prefix)
      );
      v_paused := v_paused || jsonb_build_array(v_candidate.key_id);
    else
      v_alerts := v_alerts + 1;
    end if;

    insert into private.key_spike_events (workspace_id, key_id, action, recent_nanos, baseline_nanos, fired_at)
    values (v_candidate.workspace_id, v_candidate.key_id, v_action, v_candidate.recent_nanos, v_candidate.baseline_nanos, p_now)
    returning id into v_event_id;

    -- One email per owner and admin.
    insert into public.email_outbox (kind, template, to_email, workspace_id, user_id, payload, dedupe_key)
    select
      'key_spike', 'key_spike', u.email, v_candidate.workspace_id, u.id,
      jsonb_build_object(
        'action', v_action,
        'workspace_id', v_candidate.workspace_id,
        'key_id', v_candidate.key_id,
        'key_name', left(v_candidate.name, 200),
        'key_prefix', v_candidate.prefix,
        'workspace_name', w.name,
        'recent_usd', round(v_candidate.recent_nanos / 1e9, 2),
        'baseline_usd', round(v_candidate.baseline_nanos / 1e9, 2)
      ),
      'key_spike:' || v_event_id::text || ':' || u.id::text
    from public.workspace_members wm
    join auth.users u on u.id = wm.user_id
    join public.workspaces w on w.id = v_candidate.workspace_id
    where wm.workspace_id = v_candidate.workspace_id
      and wm.role::text in ('owner', 'admin')
      and nullif(trim(u.email), '') is not null
    on conflict (dedupe_key) do nothing;
  end loop;

  return jsonb_build_object('alerts', v_alerts, 'paused', v_paused);
end;
$function$;

REVOKE ALL ON FUNCTION "public"."sweep_key_spikes"(timestamp with time zone) FROM PUBLIC, "anon", "authenticated";

REVOKE ALL ON FUNCTION "public"."sweep_key_spikes"(timestamp with time zone) FROM "postgres";

GRANT EXECUTE ON FUNCTION "public"."sweep_key_spikes"(timestamp with time zone) TO "postgres";

GRANT EXECUTE ON FUNCTION "public"."sweep_key_spikes"(timestamp with time zone) TO "service_role";

CREATE OR REPLACE FUNCTION public.key_spike_protection_get (
  p_workspace_id uuid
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
        where e.workspace_id = p_workspace_id and e.fired_at > now() - interval '30 days'
        order by e.fired_at desc
        limit 20
      ) e
      join public.keys k on k.id = e.key_id
    ), '[]'::jsonb)
  );
$function$;

REVOKE ALL ON FUNCTION "public"."key_spike_protection_get"(uuid) FROM PUBLIC, "anon", "authenticated";

REVOKE ALL ON FUNCTION "public"."key_spike_protection_get"(uuid) FROM "postgres";

GRANT EXECUTE ON FUNCTION "public"."key_spike_protection_get"(uuid) TO "postgres";

GRANT EXECUTE ON FUNCTION "public"."key_spike_protection_get"(uuid) TO "service_role";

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
