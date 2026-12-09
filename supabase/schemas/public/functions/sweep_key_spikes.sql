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
  v_window_start timestamp with time zone := p_now - interval '1 hour';
begin
  -- Spike protection for API keys (service role; the gateway's scheduled job, every 5 minutes).
  -- A key's spend over the last hour is compared with its usual hourly spend: the average over the
  -- 7 days before. Usage is rolled up in 15-minute buckets, and each window errs on the side of not
  -- pausing: the hour counts only buckets that start inside it, the one in progress included (it
  -- may read up to 15 minutes short, but spend from before it never counts), and the usual spend counts every bucket that overlaps the
  -- week, including the one straddling the start of the hour. Spend is the usage rollup plus
  -- successful video, batch, music and realtime jobs, which the rollup leaves out (as the spend
  -- rules count them, private.spend_rule_values).
  --   * Alert: at least 5x usual and at least $20 in the hour. Owners and admins are emailed;
  --     again at most every 6 hours per key.
  --   * Pause: in workspaces set to pause (the default), at least 10x usual and at least $100 in
  --     the hour, on a key older than a day. The key is paused (the gateway refuses it until
  --     someone turns it back on), the change is audited, and owners and admins are emailed.
  --     A key paused, or turned back on, in the last 24 hours is only alerted about.
  -- One sweep at a time: a second one that overlaps returns without doing anything.
  -- Only dashboard keys are watched: not app or CLI sign-ins, workload keys or Phaseo's own
  -- chat and Slack keys.
  if not pg_try_advisory_xact_lock(hashtext('public.sweep_key_spikes')) then
    return jsonb_build_object('alerts', 0, 'paused', '[]'::jsonb, 'skipped', true);
  end if;

  for v_candidate in
    with spend as (
      select u.key_id, u.workspace_id, u.cost_nanos::numeric as cost,
        u.bucket_start >= v_window_start as in_hour,
        u.bucket_start + interval '15 minutes' > v_window_start - interval '168 hours'
          and u.bucket_start < v_window_start as in_week
      from public.v2_private_usage_15m u
      where u.key_id is not null
        and u.bucket_start > v_window_start - interval '168 hours 15 minutes'
        and u.bucket_start < p_now
      union all
      select g.key_id, g.workspace_id, coalesce(g.cost_nanos, 0)::numeric,
        g.created_at >= v_window_start,
        g.created_at < v_window_start
      from public.gateway_requests g
      where g.success is true
        and g.endpoint = any (array['video.generation', 'batch', 'music.generate', 'audio.realtime'])
        and g.key_id is not null
        and g.created_at >= v_window_start - interval '168 hours'
        and g.created_at < p_now
    ),
    per_key as (
      select sp.key_id, sp.workspace_id,
        coalesce(sum(sp.cost) filter (where sp.in_hour), 0)::bigint as recent_nanos,
        (coalesce(sum(sp.cost) filter (where sp.in_week), 0) / 168)::bigint as baseline_nanos
      from spend sp
      group by sp.key_id, sp.workspace_id
    )
    select
      r.key_id,
      r.workspace_id,
      r.recent_nanos,
      k.name,
      k.prefix,
      k.created_at as key_created_at,
      r.baseline_nanos,
      coalesce(s.mode, 'pause') as mode
    from per_key r
    join public.keys k on k.id = r.key_id and k.workspace_id = r.workspace_id
    left join private.key_spike_settings s on s.workspace_id = r.workspace_id
    where k.status = 'active'
      and k.key_kind = 'standard'
      and k.name not in ('__chat_route_managed_key__', '__slack_agent_managed_key__')
      and coalesce(s.mode, 'pause') <> 'off'
      and r.recent_nanos >= 20000000000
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
      )
      -- Someone turned it back on recently (private.key_resumes, written with the change): they
      -- have seen the spend, so don't pause it again.
      and not exists (
        select 1 from private.key_resumes r
        where r.key_id = v_candidate.key_id and r.resumed_at > p_now - interval '24 hours'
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
