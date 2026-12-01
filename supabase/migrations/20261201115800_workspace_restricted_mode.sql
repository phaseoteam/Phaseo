-- Workspace restricted mode.
-- phaseo:allow-destructive-migration reason: the only DELETE statements are inside the body of the new public.delete_owned_team_workspace, which deletes one team (members, invites, join requests, workspace) when its owner asks, in a single transaction; this migration removes no rows.
--
-- Staff can restrict a workspace: its members can still sign in, but the dashboard shows an
-- "account under review" page, web-api refuses account writes and the gateway refuses every
-- request from the workspace's keys (403 workspace_restricted). Workspaces whose owner signs
-- up with a blocklisted throwaway email domain start restricted. Nothing is deleted:
-- unrestricting clears restricted_at and restores full access.
--
-- public.workspaces.restricted_at is the only new column there because members can SELECT
-- their own workspace row; the reason and the staff member who acted are kept in the
-- staff-only public.workspace_restriction_events instead. Members cannot write restricted_at:
-- authenticated only has column grants on name, slug, logo_url, publisher_handle and
-- updated_at.

-- 1. Restriction flag. Changing it queues a gateway cache publication (see the trigger below).
ALTER TABLE "public"."workspaces"
  ADD COLUMN IF NOT EXISTS "restricted_at" timestamp with time zone;

COMMENT ON COLUMN "public"."workspaces"."restricted_at" IS 'When staff (or the sign-up domain blocklist) restricted this workspace; null when unrestricted. Members cannot write it (no column grant). The reason and actor live in workspace_restriction_events.';

-- 2. Staff-only tables.
CREATE TABLE "public"."signup_domain_blocklist" (
  "domain"     text                     NOT NULL,
  "enabled"    boolean                  NOT NULL DEFAULT true,
  "note"       text,
  "created_at" timestamp with time zone NOT NULL DEFAULT now(),
  "created_by" uuid,
  "updated_at" timestamp with time zone NOT NULL DEFAULT now(),
  "updated_by" uuid,
  CONSTRAINT "signup_domain_blocklist_domain_format" CHECK (((domain = lower(domain)) AND (char_length(domain) <= 253) AND (domain ~ '^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$'::text))),
  CONSTRAINT "signup_domain_blocklist_note_length" CHECK (((note IS NULL) OR (char_length(note) <= 500))),
  CONSTRAINT "signup_domain_blocklist_pkey" PRIMARY KEY (domain)
);

ALTER TABLE "public"."signup_domain_blocklist"
  ENABLE ROW LEVEL SECURITY;

CREATE POLICY "deny_direct_client_access" ON "public"."signup_domain_blocklist"
  AS RESTRICTIVE
  FOR ALL
  TO "anon", "authenticated"
  USING (false)
  WITH CHECK (false);

COMMENT ON TABLE "public"."signup_domain_blocklist" IS 'Throwaway email domains. A workspace whose owner signs up with one (or a subdomain of one) starts restricted. Disable a row instead of deleting it.';

REVOKE ALL ON TABLE "public"."signup_domain_blocklist" FROM "anon", "authenticated", "service_role";

GRANT INSERT, SELECT, UPDATE ON TABLE "public"."signup_domain_blocklist" TO "service_role";

CREATE TABLE "public"."workspace_restriction_events" (
  "id"            uuid                     NOT NULL DEFAULT gen_random_uuid(),
  "seq"           bigint                   GENERATED ALWAYS AS IDENTITY NOT NULL,
  "workspace_id"  uuid                     NOT NULL,
  "action"        text                     NOT NULL,
  "source"        text                     NOT NULL,
  "reason"        text                     NOT NULL,
  "actor_user_id" uuid,
  "created_at"    timestamp with time zone NOT NULL DEFAULT now(),
  CONSTRAINT "workspace_restriction_events_action_check" CHECK ((action = ANY (ARRAY['restricted'::text, 'unrestricted'::text]))),
  CONSTRAINT "workspace_restriction_events_pkey" PRIMARY KEY (id),
  CONSTRAINT "workspace_restriction_events_reason_length" CHECK (((char_length(reason) >= 1) AND (char_length(reason) <= 500))),
  CONSTRAINT "workspace_restriction_events_seq_key" UNIQUE (seq),
  CONSTRAINT "workspace_restriction_events_source_check" CHECK ((source = ANY (ARRAY['admin'::text, 'automatic'::text])))
);

ALTER TABLE "public"."workspace_restriction_events"
  ENABLE ROW LEVEL SECURITY;

CREATE INDEX workspace_restriction_events_workspace_seq_idx ON public.workspace_restriction_events USING btree (workspace_id, seq DESC);

CREATE POLICY "deny_direct_client_access" ON "public"."workspace_restriction_events"
  AS RESTRICTIVE
  FOR ALL
  TO "anon", "authenticated"
  USING (false)
  WITH CHECK (false);

COMMENT ON TABLE "public"."workspace_restriction_events" IS 'Append-only, staff-only history of workspace restrictions: who restricted or unrestricted a workspace and why. Never shown to workspace members.';

COMMENT ON COLUMN "public"."workspace_restriction_events"."seq" IS 'Order the events were recorded in. Assigned while the workspace row is locked, so the highest seq is the latest transition; created_at (transaction start time) is for display only.';

REVOKE ALL ON TABLE "public"."workspace_restriction_events" FROM "anon", "authenticated", "service_role";

GRANT INSERT, SELECT ON TABLE "public"."workspace_restriction_events" TO "service_role";

REVOKE ALL ON SEQUENCE "public"."workspace_restriction_events_seq_seq" FROM "anon", "authenticated", "service_role";

INSERT INTO public.signup_domain_blocklist (domain, note)
VALUES ('euploading.com', 'Throwaway domain used by automated sign-ups since 2026-11-30')
ON CONFLICT (domain) DO NOTHING;

-- 3. Sign-up auto-restriction.
CREATE OR REPLACE FUNCTION private.blocked_signup_domain (
  p_email text
)
  RETURNS text
  LANGUAGE sql
  STABLE
  SECURITY DEFINER
  SET search_path TO ''
  AS $function$
  -- The enabled blocklist entry matching the email's domain or a parent of it, or null.
  select b.domain
  from public.signup_domain_blocklist b
  where b.enabled
    and position('@' in coalesce(p_email, '')) > 0
    and (
      lower(split_part(p_email, '@', 2)) = b.domain
      or right(lower(split_part(p_email, '@', 2)), char_length(b.domain) + 1) = '.' || b.domain
    )
  order by char_length(b.domain) desc
  limit 1;
$function$;

REVOKE ALL ON FUNCTION "private"."blocked_signup_domain"(text) FROM PUBLIC;

REVOKE ALL ON FUNCTION "private"."blocked_signup_domain"(text) FROM "postgres";

GRANT EXECUTE ON FUNCTION "private"."blocked_signup_domain"(text) TO "postgres";

GRANT EXECUTE ON FUNCTION "private"."blocked_signup_domain"(text) TO "service_role";

CREATE OR REPLACE FUNCTION private.apply_workspace_signup_restriction()
  RETURNS TRIGGER
  LANGUAGE plpgsql
  SECURITY DEFINER
  SET search_path TO ''
  AS $function$
declare
  v_email text;
  v_domain text;
  v_reason text;
begin
  -- Runs BEFORE INSERT on public.workspaces, so every creation path (sign-up provisioning,
  -- new teams, provider enrolment) is covered in the same transaction as the insert.
  if new.restricted_at is not null or new.owner_user_id is null then
    return new;
  end if;

  select u.email into v_email from auth.users u where u.id = new.owner_user_id;
  v_domain := private.blocked_signup_domain(v_email);
  if v_domain is not null then
    v_reason := 'Owner email domain is on the sign-up blocklist (' || v_domain || ')';
  elsif exists (
    select 1 from public.workspaces w
    where w.owner_user_id = new.owner_user_id and w.restricted_at is not null
  ) then
    -- Otherwise a restricted owner could start over in a fresh workspace.
    v_reason := 'Owner already owns a restricted workspace';
  else
    return new;
  end if;

  new.restricted_at := now();
  insert into public.workspace_restriction_events (workspace_id, action, source, reason, actor_user_id)
  values (new.id, 'restricted', 'automatic', v_reason, null);
  return new;
end;
$function$;

REVOKE ALL ON FUNCTION "private"."apply_workspace_signup_restriction"() FROM PUBLIC;

REVOKE ALL ON FUNCTION "private"."apply_workspace_signup_restriction"() FROM "postgres";

GRANT EXECUTE ON FUNCTION "private"."apply_workspace_signup_restriction"() TO "postgres";

CREATE OR REPLACE TRIGGER workspaces_apply_signup_restriction
  BEFORE INSERT ON public.workspaces
  FOR EACH ROW
  EXECUTE FUNCTION private.apply_workspace_signup_restriction();

-- 4. Restriction changes invalidate the gateway's cached request context (drained every minute).
CREATE OR REPLACE TRIGGER gateway_workspace_publication
  AFTER UPDATE OF tier, billing_mode, restricted_at ON public.workspaces
  FOR EACH ROW
  WHEN (((old.tier IS DISTINCT FROM new.tier) OR (old.billing_mode IS DISTINCT FROM new.billing_mode) OR (old.restricted_at IS DISTINCT FROM new.restricted_at)))
  EXECUTE FUNCTION private.capture_gateway_workspace_publication();

-- 5. Staff tools (service role only; web-api checks public.users.role = 'admin').
CREATE OR REPLACE FUNCTION public.set_workspace_restriction (
  p_workspace_id  uuid,
  p_restricted    boolean,
  p_reason        text,
  p_actor_user_id uuid
)
  RETURNS TABLE (
    workspace_id  uuid,
    restricted_at timestamp with time zone,
    changed       boolean
  )
  LANGUAGE plpgsql
  SECURITY DEFINER
  SET search_path TO ''
  AS $function$
declare
  v_current timestamp with time zone;
  v_found boolean;
  v_reason text := nullif(trim(coalesce(p_reason, '')), '');
begin
  if p_workspace_id is null or p_restricted is null then
    raise exception using errcode = '22023', message = 'invalid_restriction';
  end if;
  if v_reason is null or char_length(v_reason) > 500 then
    raise exception using errcode = '22023', message = 'restriction_reason_required';
  end if;

  select true, w.restricted_at into v_found, v_current
  from public.workspaces w
  where w.id = p_workspace_id
  for update;
  if v_found is null then
    raise exception using errcode = 'P0002', message = 'workspace_not_found';
  end if;

  -- Already in the requested state: nothing to record.
  if (v_current is not null) = p_restricted then
    return query select p_workspace_id, v_current, false;
    return;
  end if;

  -- Only the flag changes; nothing in the workspace is removed, so unrestricting restores access.
  -- The publication trigger on restricted_at invalidates the gateway's cached request context.
  update public.workspaces w
  set restricted_at = case when p_restricted then now() else null end
  where w.id = p_workspace_id
  returning w.restricted_at into v_current;

  insert into public.workspace_restriction_events (workspace_id, action, source, reason, actor_user_id)
  values (p_workspace_id, case when p_restricted then 'restricted' else 'unrestricted' end, 'admin', v_reason, p_actor_user_id);

  return query select p_workspace_id, v_current, true;
end;
$function$;

COMMENT ON FUNCTION "public"."set_workspace_restriction"(uuid, boolean, text, uuid) IS 'Staff tool: restrict or unrestrict a workspace and record who did it and why in workspace_restriction_events.';

REVOKE ALL ON FUNCTION "public"."set_workspace_restriction"(uuid, boolean, text, uuid) FROM PUBLIC, "anon", "authenticated";

REVOKE ALL ON FUNCTION "public"."set_workspace_restriction"(uuid, boolean, text, uuid) FROM "postgres";

GRANT EXECUTE ON FUNCTION "public"."set_workspace_restriction"(uuid, boolean, text, uuid) TO "postgres";

GRANT EXECUTE ON FUNCTION "public"."set_workspace_restriction"(uuid, boolean, text, uuid) TO "service_role";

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
    order by ev.seq desc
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

-- 6. Gateway: the request context marks a restricted workspace's key as not ok.
CREATE OR REPLACE FUNCTION private.gateway_context_access (
  workspace_id uuid,
  model        text,
  endpoint     text,
  api_key_id   uuid
)
  RETURNS jsonb
  LANGUAGE plpgsql
  SET search_path TO ''
  AS $function$
declare
  credit_status       jsonb;
  key_status          jsonb;
  key_limit_status    jsonb;
  min_balance_nanos bigint := case when endpoint like 'video.%' or endpoint like 'batch%' then 1000000000 else 100000000 end; -- 1.00 USD

  providers           jsonb;
  pricing             jsonb;
  preset_data         jsonb := null;
  preset_matches      jsonb := null;

  -- key row fields
  v_key_active        boolean;
  v_key_team_ok       boolean;
  v_soft_blocked      boolean;
  v_workspace_restricted boolean;

  v_day_req_limit     bigint;
  v_wk_req_limit      bigint;
  v_mo_req_limit      bigint;
  v_day_cost_limit    bigint;
  v_wk_cost_limit     bigint;
  v_mo_cost_limit     bigint;

  now_utc             timestamptz := (now() at time zone 'utc');
  day_start           timestamptz := date_trunc('day',  now_utc);
  week_start          timestamptz := date_trunc('week', now_utc);   -- Monday 00:00 UTC
  month_start         timestamptz := date_trunc('month', now_utc);

  used_day_reqs       bigint;
  used_wk_reqs        bigint;
  used_mo_reqs        bigint;
  used_day_cost       bigint;
  used_wk_cost        bigint;
  used_mo_cost        bigint;

  within_limits       boolean := true;
  limit_reason        text := null;
  limit_window        text := null;
  limit_metric        text := null;
  current_value       bigint := null;
  limit_value         bigint := null;
  limit_reset_at      timestamptz := null;

  -- Preset handling
  is_preset           boolean := false;
  preset_name         text := null;
  preset_publisher    text := null;

  -- Resolve model from alias if exists
  resolved_model      text := gateway_context_access.model;
  base_model          text;

  team_enrichment     jsonb;
  key_enrichment      jsonb;

  -- Team aggregates
  team_total_requests bigint;
  team_total_spend_nanos bigint;
  team_spend_24h_nanos bigint;
  team_spend_7d_nanos bigint;
  team_spend_30d_nanos bigint;
  team_requests_1h bigint;
  team_requests_24h bigint;
  team_created_at timestamptz;
  team_tier text;
  team_balance_nanos bigint;
  team_reserved_nanos bigint;

  -- Key aggregates
  key_name text;
  key_created_at timestamptz;
  key_total_requests bigint;
  key_total_spend_nanos bigint;
begin
  base_model := gateway_context_access.model;
  -- hard requirement: key must be provided
  if gateway_context_access.api_key_id is null then
    raise exception using errcode = '22023', message = 'missing_api_key', detail = 'api_key_id is required';
  end if;

  -- Check if model is a preset (starts with @)
  if base_model like '@%' then
    is_preset := true;
    preset_name := substring(base_model from 2); -- Remove @ prefix

    -- Fetch preset configuration. Qualified references resolve a
    -- public publisher globally; unqualified references remain workspace-local.
    if position('/' in preset_name) > 0 then
      preset_publisher := split_part(preset_name, '/', 1);
      preset_name := substring(preset_name from position('/' in preset_name) + 1);
      select jsonb_agg(m.match) into preset_matches from (
        select jsonb_build_object(
        'id', p.id, 'name', p.name, 'slug', p.slug, 'description', p.description,
        'config', p.config, 'visibility', p.visibility, 'publisher', w.publisher_handle
      ) as match
      from public.presets p
      join public.workspaces w on w.id = p.workspace_id
      where p.archived_at is null and lower(p.slug) = lower(preset_name)
        and p.visibility = 'public'
        and true
        and (lower(w.publisher_handle) = lower(preset_publisher) or exists (select 1 from public.workspace_publisher_handle_aliases alias where alias.workspace_id = w.id and alias.handle = lower(preset_publisher)))
      limit 2
      ) m;
      -- Slugs are matched case-insensitively; two matches would make the choice arbitrary.
      if jsonb_array_length(coalesce(preset_matches, '[]'::jsonb)) > 1 then
        raise exception using
          errcode = '22023',
          message = 'preset_ambiguous',
          detail = format('Preset "%s" matches more than one preset', preset_name);
      end if;
      preset_data := preset_matches -> 0;
    else
      select jsonb_agg(m.match) into preset_matches from (
        select jsonb_build_object(
        'id', p.id, 'name', p.name,
        'slug', coalesce(nullif(p.slug, ''), regexp_replace(p.name, '^@', '')),
        'description', p.description, 'config', p.config, 'visibility', p.visibility
      ) as match
      from public.presets p
      where p.archived_at is null and lower(coalesce(nullif(p.slug, ''), regexp_replace(p.name, '^@', ''))) = lower(preset_name)
        and p.workspace_id = gateway_context_access.workspace_id
        and (
          p.visibility in ('public', 'team')
          or p.created_by = (
            select ak.created_by from public.keys ak
            where ak.id = gateway_context_access.api_key_id
              and ak.workspace_id = gateway_context_access.workspace_id
              and ak.status = 'active'
          )
        )
      limit 2
      ) m;
      -- Slugs are matched case-insensitively; two matches would make the choice arbitrary.
      if jsonb_array_length(coalesce(preset_matches, '[]'::jsonb)) > 1 then
        raise exception using
          errcode = '22023',
          message = 'preset_ambiguous',
          detail = format('Preset "%s" matches more than one preset', preset_name);
      end if;
      preset_data := preset_matches -> 0;
    end if;

    if preset_data is null then
      raise exception using
        errcode = '22023',
        message = 'preset_not_found',
        detail = format('Preset "%s" not found or not accessible', preset_name);
    end if;

    -- Extract model from preset config (fallback to default/default_model/model/first models entry)
    base_model := coalesce(
      preset_data->'config'->>'defaultModel',
      preset_data->'config'->>'default_model',
      preset_data->'config'->>'model',
      preset_data->'config'->'models'->>0,
      preset_data->'config'->'allowedModels'->>0,
      preset_data->'config'->'allowed_models'->>0
    );

    if base_model is null then
      raise exception using
        errcode = '22023',
        message = 'preset_no_model',
        detail = format('Preset "%s" has no model configured', preset_name);
    end if;
  end if;

  -- Resolve alias/model indirection:
  -- 1) explicit alias table (`v2_model_aliases`)
  -- 2) provider-scoped slug form (`provider/provider_model_slug`)
  resolved_model := coalesce(
    (
      select a.api_model_id
      from (select alias_slug, model_slug as api_model_id, enabled as is_enabled from public.v2_model_aliases) a
      where a.alias_slug = base_model
        and a.is_enabled = true
        and a.api_model_id is not null
      limit 1
    ),
    (
      select m.api_model_id
      from (select provider_model_id as provider_api_model_id, provider_slug as provider_id, model_slug as api_model_id, model_slug as model_id, provider_model_slug, routing_enabled as is_active_gateway, status as routing_status, input_modalities, output_modalities, context_length, max_output_tokens, effective_from, effective_to, created_at, updated_at from public.v2_model_provider_routes) m
      where position('/' in base_model) > 0
        and m.provider_id = split_part(base_model, '/', 1)
        and m.provider_model_slug = regexp_replace(base_model, '^[^/]+/', '')
        and m.is_active_gateway
        and (m.effective_from is null or m.effective_from <= now() at time zone 'utc')
        and (m.effective_to   is null or (now() at time zone 'utc') < m.effective_to)
      order by coalesce(m.effective_from, to_timestamp(0)) desc, m.provider_api_model_id
      limit 1
    ),
    base_model
  );

  -- validate key row, status, and team
  select
    (k.status = 'active'),
    (k.workspace_id = gateway_context_access.workspace_id),
    k.soft_blocked,
    -- Restricted workspaces (public.workspaces.restricted_at) are refused below; read in the
    -- same statement so the check adds no round trip.
    (select w.restricted_at is not null from public.workspaces w where w.id = k.workspace_id),
    k.daily_limit_requests,   k.weekly_limit_requests,   k.monthly_limit_requests,
    k.daily_limit_cost_nanos, k.weekly_limit_cost_nanos, k.monthly_limit_cost_nanos
  into
    v_key_active,
    v_key_team_ok,
    v_soft_blocked,
    v_workspace_restricted,
    v_day_req_limit, v_wk_req_limit, v_mo_req_limit,
    v_day_cost_limit, v_wk_cost_limit, v_mo_cost_limit
  from public.keys k
  where k.id = gateway_context_access.api_key_id
  limit 1;

  if v_key_active is null then
    raise exception using errcode = '22023', message = 'api_key_not_found', detail = 'key id does not exist';
  end if;
  if not v_key_team_ok then
    raise exception using errcode = '22023', message = 'api_key_wrong_team', detail = 'key does not belong to provided workspace_id';
  end if;
  if not v_key_active then
    raise exception using errcode = '22023', message = 'api_key_inactive', detail = 'key status is not active';
  end if;

  key_status := jsonb_build_object('ok', true, 'mode', 'first_party');
  if coalesce(v_workspace_restricted, false) then
    key_status := jsonb_build_object('ok', false, 'mode', 'first_party', 'reason', 'workspace_restricted');
  end if;

  -- credit check
  credit_status :=
    coalesce((
      select case
        when greatest(coalesce(w.balance_nanos, 0)::bigint - coalesce(w.reserved_nanos, 0)::bigint, 0) >= min_balance_nanos then
          jsonb_build_object(
            'ok', true,
            'balance_nanos', greatest(coalesce(w.balance_nanos, 0)::bigint - coalesce(w.reserved_nanos, 0)::bigint, 0),
            'raw_balance_nanos', coalesce(w.balance_nanos, 0)::bigint,
            'reserved_nanos', coalesce(w.reserved_nanos, 0)::bigint,
            'available_nanos', greatest(coalesce(w.balance_nanos, 0)::bigint - coalesce(w.reserved_nanos, 0)::bigint, 0)
          )
        else
          jsonb_build_object(
            'ok', false,
            'reason', 'insufficient_funds',
            'balance_nanos', greatest(coalesce(w.balance_nanos, 0)::bigint - coalesce(w.reserved_nanos, 0)::bigint, 0),
            'raw_balance_nanos', coalesce(w.balance_nanos, 0)::bigint,
            'reserved_nanos', coalesce(w.reserved_nanos, 0)::bigint,
            'available_nanos', greatest(coalesce(w.balance_nanos, 0)::bigint - coalesce(w.reserved_nanos, 0)::bigint, 0)
          )
      end
      from public.wallets w
      where w.workspace_id = gateway_context_access.workspace_id
      limit 1
    ), jsonb_build_object('ok', false, 'reason', 'wallet_missing'));

  -- per-key limits (requests + cost)
  -- Unlimited keys need no history read. Unknown telemetry stays NULL.
  if greatest(v_day_req_limit, v_wk_req_limit, v_mo_req_limit,
      v_day_cost_limit, v_wk_cost_limit, v_mo_cost_limit) > 0 then
  select
    count(*) filter (where gr.served and gr.at >= day_start)                    as used_day_reqs,
    count(*) filter (where gr.served and gr.at >= week_start)                   as used_wk_reqs,
    count(*) filter (where gr.served and gr.at >= month_start)                  as used_mo_reqs,
    coalesce(sum(gr.nanos) filter (where gr.at >= day_start), 0)::bigint   as used_day_cost,
    coalesce(sum(gr.nanos) filter (where gr.at >= week_start), 0)::bigint  as used_wk_cost,
    coalesce(sum(gr.nanos) filter (where gr.at >= month_start), 0)::bigint as used_mo_cost
  into
    used_day_reqs, used_wk_reqs, used_mo_reqs,
    used_day_cost, used_wk_cost, used_mo_cost
  -- The key's usage (private.key_spend_items): successful requests count as requests and cost,
  -- charged ones that did not succeed and money movements as cost only.
  from private.key_spend_items(gateway_context_access.workspace_id, least(week_start, month_start), array[gateway_context_access.api_key_id]) gr;
  end if;

  if v_soft_blocked then
    within_limits := false;
    limit_reason := 'key_limit_soft_blocked';
    limit_metric := 'soft_blocked';
  end if;
  if within_limits and v_day_req_limit > 0 and used_day_reqs >= v_day_req_limit then
    within_limits := false;
    limit_reason := 'daily_request_limit_reached';
    limit_window := 'daily';
    limit_metric := 'requests';
    current_value := used_day_reqs;
    limit_value := v_day_req_limit;
    limit_reset_at := day_start + interval '1 day';
  end if;
  if within_limits and v_wk_req_limit > 0 and used_wk_reqs >= v_wk_req_limit then
    within_limits := false;
    limit_reason := 'weekly_request_limit_reached';
    limit_window := 'weekly';
    limit_metric := 'requests';
    current_value := used_wk_reqs;
    limit_value := v_wk_req_limit;
    limit_reset_at := week_start + interval '1 week';
  end if;
  if within_limits and v_mo_req_limit > 0 and used_mo_reqs >= v_mo_req_limit then
    within_limits := false;
    limit_reason := 'monthly_request_limit_reached';
    limit_window := 'monthly';
    limit_metric := 'requests';
    current_value := used_mo_reqs;
    limit_value := v_mo_req_limit;
    limit_reset_at := month_start + interval '1 month';
  end if;
  if within_limits and v_day_cost_limit > 0 and used_day_cost >= v_day_cost_limit then
    within_limits := false;
    limit_reason := 'daily_cost_limit_reached';
    limit_window := 'daily';
    limit_metric := 'cost';
    current_value := used_day_cost;
    limit_value := v_day_cost_limit;
    limit_reset_at := day_start + interval '1 day';
  end if;
  if within_limits and v_wk_cost_limit > 0 and used_wk_cost >= v_wk_cost_limit then
    within_limits := false;
    limit_reason := 'weekly_cost_limit_reached';
    limit_window := 'weekly';
    limit_metric := 'cost';
    current_value := used_wk_cost;
    limit_value := v_wk_cost_limit;
    limit_reset_at := week_start + interval '1 week';
  end if;
  if within_limits and v_mo_cost_limit > 0 and used_mo_cost >= v_mo_cost_limit then
    within_limits := false;
    limit_reason := 'monthly_cost_limit_reached';
    limit_window := 'monthly';
    limit_metric := 'cost';
    current_value := used_mo_cost;
    limit_value := v_mo_cost_limit;
    limit_reset_at := month_start + interval '1 month';
  end if;

  key_limit_status :=
    jsonb_build_object(
      'ok', within_limits,
      'reason', limit_reason,
      'limit_window', limit_window,
      'limit_metric', limit_metric,
      'current_value', current_value,
      'limit_value', limit_value,
      'reset_at', to_jsonb(limit_reset_at),
      'now', to_jsonb(now_utc),
      'buckets', jsonb_build_object(
        'daily', jsonb_build_object(
          'window_start', to_jsonb(day_start),
          'requests_used', used_day_reqs,
          'requests_limit', v_day_req_limit,
          'cost_used_nanos', used_day_cost,
          'cost_limit_nanos', v_day_cost_limit
        ),
        'weekly', jsonb_build_object(
          'window_start', to_jsonb(week_start),
          'requests_used', used_wk_reqs,
          'requests_limit', v_wk_req_limit,
          'cost_used_nanos', used_wk_cost,
          'cost_limit_nanos', v_wk_cost_limit
        ),
        'monthly', jsonb_build_object(
          'window_start', to_jsonb(month_start),
          'requests_used', used_mo_reqs,
          'requests_limit', v_mo_req_limit,
          'cost_used_nanos', used_mo_cost,
          'cost_limit_nanos', v_mo_cost_limit
        )
      )
    );

  -- ============================================================================
  -- TEAM & KEY ENRICHMENT (Wide Event Context for Observability)
  -- Purpose: Gather user/team context for comprehensive logging (loggingsucks.com pattern)
  -- ============================================================================
  -- Team metadata & wallet
  select
    t.created_at,
    coalesce(t.tier, 'basic'),
    greatest(coalesce(w.balance_nanos, 0)::bigint - coalesce(w.reserved_nanos, 0)::bigint, 0),
    coalesce(w.reserved_nanos, 0)::bigint
  into
    team_created_at,
    team_tier,
    team_balance_nanos,
    team_reserved_nanos
  from public.workspaces t
  left join public.wallets w on w.workspace_id = t.id
  where t.id = gateway_context_access.workspace_id
  limit 1;

  -- Historical analytics belong in reporting, not request admission.
  -- Leave their enrichment fields NULL instead of scanning lifetime logs.

  -- Calculate tier using calendar-month qualification + lock-window grace.
  -- Function maintains team tier/counters in database when state changes.
  team_tier := public.calculate_tier_with_grace(gateway_context_access.workspace_id, team_spend_30d_nanos);

  team_enrichment := jsonb_build_object(
    'tier', team_tier,
    'created_at', to_jsonb(team_created_at),
    'account_age_days', extract(epoch from (now_utc - team_created_at)) / 86400,
    'balance_nanos', team_balance_nanos,
    'available_nanos', team_balance_nanos,
    'reserved_nanos', team_reserved_nanos,
    'balance_usd', round((team_balance_nanos::numeric / 1000000000.0)::numeric, 2),
    'balance_is_low', team_balance_nanos < min_balance_nanos,
    'total_requests', team_total_requests,
    'total_spend_nanos', team_total_spend_nanos,
    'total_spend_usd', round((team_total_spend_nanos::numeric / 1000000000.0)::numeric, 2),
    'spend_24h_nanos', team_spend_24h_nanos,
    'spend_24h_usd', round((team_spend_24h_nanos::numeric / 1000000000.0)::numeric, 4),
    'spend_7d_nanos', team_spend_7d_nanos,
    'spend_7d_usd', round((team_spend_7d_nanos::numeric / 1000000000.0)::numeric, 2),
    'spend_30d_nanos', team_spend_30d_nanos,
    'spend_30d_usd', round((team_spend_30d_nanos::numeric / 1000000000.0)::numeric, 2),
    'requests_1h', team_requests_1h,
    'requests_24h', team_requests_24h
  );

  -- Key metadata & aggregates
  select
    k.name,
    k.created_at
  into
    key_name,
    key_created_at
  from public.keys k
  where k.id = gateway_context_access.api_key_id
  limit 1;

  -- Lifetime key analytics are not required to authenticate or enforce limits.

  key_enrichment := jsonb_build_object(
    'name', key_name,
    'created_at', to_jsonb(key_created_at),
    'key_age_days', extract(epoch from (now_utc - key_created_at)) / 86400,
    'total_requests', key_total_requests,
    'total_spend_nanos', key_total_spend_nanos,
    'total_spend_usd', round((key_total_spend_nanos::numeric / 1000000000.0)::numeric, 2),
    'requests_today', used_day_reqs,
    'spend_today_nanos', used_day_cost,
    'spend_today_usd', round((used_day_cost::numeric / 1000000000.0)::numeric, 4),
    'daily_limit_pct', case
      when v_day_req_limit > 0 then round((used_day_reqs::numeric / v_day_req_limit::numeric * 100)::numeric, 1)
      else null
    end
  );

  providers := '[]'::jsonb;
  pricing := '{}'::jsonb;

  return jsonb_build_object(
    'workspace_id', gateway_context_access.workspace_id,
    'resolved_model', resolved_model,
    'preset', preset_data,
    'key_ok', key_status,
    'key_limit_ok', key_limit_status,
    'credit_ok', credit_status,
    'providers', providers,
    'pricing', pricing,
    'team_enrichment', team_enrichment,
    'key_enrichment', key_enrichment
  );
end;

$function$;

GRANT EXECUTE ON FUNCTION "private"."gateway_context_access"(uuid, text, text, uuid) TO "service_role";

REVOKE ALL ON FUNCTION "private"."gateway_context_access"(uuid, text, text, uuid) FROM PUBLIC;

REVOKE ALL ON FUNCTION "private"."gateway_context_access"(uuid, text, text, uuid) FROM "postgres";

GRANT EXECUTE ON FUNCTION "private"."gateway_context_access"(uuid, text, text, uuid) TO "postgres";

CREATE OR REPLACE FUNCTION public.gateway_fetch_request_context_without_workspace_budget (
  workspace_id uuid,
  model        text,
  endpoint     text,
  api_key_id   uuid
)
  RETURNS jsonb
  LANGUAGE plpgsql
  SECURITY DEFINER
  SET search_path TO 'public'
  AS $function$
declare
  credit_status       jsonb;
  key_status          jsonb;
  key_limit_status    jsonb;
  min_balance_nanos bigint := case when endpoint like 'video.%' or endpoint like 'batch%' then 1000000000 else 100000000 end; -- 1.00 USD

  providers           jsonb;
  pricing             jsonb;
  preset_data         jsonb := null;
  preset_matches      jsonb := null;

  -- key row fields
  v_key_active        boolean;
  v_key_team_ok       boolean;
  v_soft_blocked      boolean;
  v_workspace_restricted boolean;

  v_day_req_limit     bigint;
  v_wk_req_limit      bigint;
  v_mo_req_limit      bigint;
  v_day_cost_limit    bigint;
  v_wk_cost_limit     bigint;
  v_mo_cost_limit     bigint;

  now_utc             timestamptz := (now() at time zone 'utc');
  day_start           timestamptz := date_trunc('day',  now_utc);
  week_start          timestamptz := date_trunc('week', now_utc);   -- Monday 00:00 UTC
  month_start         timestamptz := date_trunc('month', now_utc);

  used_day_reqs       bigint;
  used_wk_reqs        bigint;
  used_mo_reqs        bigint;
  used_day_cost       bigint;
  used_wk_cost        bigint;
  used_mo_cost        bigint;

  within_limits       boolean := true;
  limit_reason        text := null;
  limit_window        text := null;
  limit_metric        text := null;
  current_value       bigint := null;
  limit_value         bigint := null;
  limit_reset_at      timestamptz := null;

  -- Preset handling
  is_preset           boolean := false;
  preset_name         text := null;
  preset_publisher    text := null;
  preset_ref          text := null;
  pinned_version      jsonb := null;

  -- Resolve model from alias if exists
  resolved_model      text := gateway_fetch_request_context_without_workspace_budget.model;
  base_model          text;

  team_enrichment     jsonb;
  key_enrichment      jsonb;

  -- Team aggregates
  team_total_requests bigint;
  team_total_spend_nanos bigint;
  team_spend_24h_nanos bigint;
  team_spend_7d_nanos bigint;
  team_spend_30d_nanos bigint;
  team_requests_1h bigint;
  team_requests_24h bigint;
  team_created_at timestamptz;
  team_tier text;
  team_balance_nanos bigint;
  team_reserved_nanos bigint;

  -- Key aggregates
  key_name text;
  key_created_at timestamptz;
  key_total_requests bigint;
  key_total_spend_nanos bigint;
begin
  base_model := gateway_fetch_request_context_without_workspace_budget.model;
  -- hard requirement: key must be provided
  if gateway_fetch_request_context_without_workspace_budget.api_key_id is null then
    raise exception using errcode = '22023', message = 'missing_api_key', detail = 'api_key_id is required';
  end if;

  -- Check if model is a preset (starts with @)
  if base_model like '@%' then
    is_preset := true;
    preset_name := substring(base_model from 2); -- Remove @ prefix
    -- "@slug@ref" and "@handle/slug@ref" pin a published version: its label
    -- (v3, 1.2.0, 2026.10.27) or a named label such as production.
    if position('@' in preset_name) > 0 then
      preset_ref := substring(preset_name from position('@' in preset_name) + 1);
      preset_name := substring(preset_name from 1 for position('@' in preset_name) - 1);
    end if;

    -- Fetch preset configuration. Qualified references resolve a
    -- public publisher globally; unqualified references remain workspace-local.
    if position('/' in preset_name) > 0 then
      preset_publisher := split_part(preset_name, '/', 1);
      preset_name := substring(preset_name from position('/' in preset_name) + 1);
      select jsonb_agg(m.match) into preset_matches from (
        select jsonb_build_object(
        'id', p.id, 'name', p.name, 'slug', p.slug, 'description', p.description,
        'config', p.config, 'visibility', p.visibility, 'publisher', w.publisher_handle,
        'version_id', p.active_version_id,
        'version_label', (select v.version_label from public.preset_versions v where v.id = p.active_version_id)
      ) as match
      from public.presets p
      join public.workspaces w on w.id = p.workspace_id
      where p.archived_at is null and lower(p.slug) = lower(preset_name)
        and p.visibility = 'public'
        and true
        and (lower(w.publisher_handle) = lower(preset_publisher) or exists (select 1 from public.workspace_publisher_handle_aliases alias where alias.workspace_id = w.id and alias.handle = lower(preset_publisher)))
      limit 2
      ) m;
      -- Slugs are matched case-insensitively; two matches would make the choice arbitrary.
      if jsonb_array_length(coalesce(preset_matches, '[]'::jsonb)) > 1 then
        raise exception using
          errcode = '22023',
          message = 'preset_ambiguous',
          detail = format('Preset "%s" matches more than one preset', preset_name);
      end if;
      preset_data := preset_matches -> 0;
    else
      select jsonb_agg(m.match) into preset_matches from (
        select jsonb_build_object(
        'id', p.id, 'name', p.name,
        'slug', coalesce(nullif(p.slug, ''), regexp_replace(p.name, '^@', '')),
        'description', p.description, 'config', p.config, 'visibility', p.visibility,
        'version_id', p.active_version_id,
        'version_label', (select v.version_label from public.preset_versions v where v.id = p.active_version_id)
      ) as match
      from public.presets p
      where p.archived_at is null and lower(coalesce(nullif(p.slug, ''), regexp_replace(p.name, '^@', ''))) = lower(preset_name)
        and p.workspace_id = gateway_fetch_request_context_without_workspace_budget.workspace_id
        and (
          p.visibility in ('public', 'team')
          or p.created_by = (
            select ak.created_by from public.keys ak
            where ak.id = gateway_fetch_request_context_without_workspace_budget.api_key_id
              and ak.workspace_id = gateway_fetch_request_context_without_workspace_budget.workspace_id
              and ak.status = 'active'
          )
        )
      limit 2
      ) m;
      -- Slugs are matched case-insensitively; two matches would make the choice arbitrary.
      if jsonb_array_length(coalesce(preset_matches, '[]'::jsonb)) > 1 then
        raise exception using
          errcode = '22023',
          message = 'preset_ambiguous',
          detail = format('Preset "%s" matches more than one preset', preset_name);
      end if;
      preset_data := preset_matches -> 0;
    end if;

    if preset_data is null then
      raise exception using
        errcode = '22023',
        message = 'preset_not_found',
        detail = format('Preset "%s" not found or not accessible', preset_name);
    end if;

    if preset_ref is not null then
      -- An exact version label (v3, 1.2.0, 2026.10.27) wins; otherwise a named
      -- label points at a version. Labels never look like version labels.
      -- Public references reach public versions only; workspace references
      -- apply the preset access rule to the pinned version's visibility.
      select jsonb_build_object(
        'name', v.name, 'slug', v.slug, 'description', v.description,
        'config', v.config, 'visibility', v.visibility,
        'version_id', v.id, 'version_label', v.version_label, 'ref', preset_ref
      ) into pinned_version
      from public.preset_versions v
      where v.preset_id = (preset_data->>'id')::uuid
        and v.id = coalesce(
          (select exact.id from public.preset_versions exact
            where exact.preset_id = v.preset_id and exact.version_label = preset_ref),
          (select l.version_id from public.preset_version_labels l
            where l.preset_id = v.preset_id and l.label = lower(preset_ref))
        )
        and case
          when preset_publisher is not null then v.visibility = 'public'
          else v.visibility in ('public', 'team') or exists (
            select 1 from public.presets p
            join public.keys ak on ak.created_by = p.created_by
            where p.id = v.preset_id
              and ak.id = gateway_fetch_request_context_without_workspace_budget.api_key_id
              and ak.workspace_id = gateway_fetch_request_context_without_workspace_budget.workspace_id
              and ak.status = 'active'
          )
        end;
      if pinned_version is null then
        raise exception using
          errcode = '22023',
          message = 'preset_version_not_found',
          detail = format('Version "%s" of preset "%s" not found', preset_ref, preset_name);
      end if;
      preset_data := preset_data || pinned_version;
    end if;

    -- Extract model from preset config (fallback to default/default_model/model/first models entry)
    base_model := coalesce(
      preset_data->'config'->>'defaultModel',
      preset_data->'config'->>'default_model',
      preset_data->'config'->>'model',
      preset_data->'config'->'models'->>0,
      preset_data->'config'->'allowedModels'->>0,
      preset_data->'config'->'allowed_models'->>0
    );

    if base_model is null then
      raise exception using
        errcode = '22023',
        message = 'preset_no_model',
        detail = format('Preset "%s" has no model configured', preset_name);
    end if;
  end if;

  -- Resolve alias/model indirection:
  -- 1) explicit alias table (`v2_model_aliases`)
  -- 2) provider-scoped slug form (`provider/provider_model_slug`)
  resolved_model := coalesce(
    (
      select a.api_model_id
      from (select alias_slug, model_slug as api_model_id, enabled as is_enabled from public.v2_model_aliases) a
      where a.alias_slug = base_model
        and a.is_enabled = true
        and a.api_model_id is not null
      limit 1
    ),
    (
      select m.api_model_id
      from (select provider_model_id as provider_api_model_id, provider_slug as provider_id, model_slug as api_model_id, model_slug as model_id, provider_model_slug, routing_enabled as is_active_gateway, status as routing_status, input_modalities, output_modalities, context_length, max_output_tokens, effective_from, effective_to, created_at, updated_at, metadata from public.v2_model_provider_routes) m
      where position('/' in base_model) > 0
        and m.provider_id = split_part(base_model, '/', 1)
        and m.provider_model_slug = regexp_replace(base_model, '^[^/]+/', '')
        and m.is_active_gateway
        and (m.effective_from is null or m.effective_from <= now() at time zone 'utc')
        and (m.effective_to   is null or (now() at time zone 'utc') < m.effective_to)
      order by coalesce(m.effective_from, to_timestamp(0)) desc, m.provider_api_model_id
      limit 1
    ),
    base_model
  );

  -- validate key row, status, and team
  select
    (k.status = 'active'),
    (k.workspace_id = gateway_fetch_request_context_without_workspace_budget.workspace_id),
    k.soft_blocked,
    -- Restricted workspaces (public.workspaces.restricted_at) are refused below; read in the
    -- same statement so the check adds no round trip.
    (select w.restricted_at is not null from public.workspaces w where w.id = k.workspace_id),
    k.daily_limit_requests,   k.weekly_limit_requests,   k.monthly_limit_requests,
    k.daily_limit_cost_nanos, k.weekly_limit_cost_nanos, k.monthly_limit_cost_nanos
  into
    v_key_active,
    v_key_team_ok,
    v_soft_blocked,
    v_workspace_restricted,
    v_day_req_limit, v_wk_req_limit, v_mo_req_limit,
    v_day_cost_limit, v_wk_cost_limit, v_mo_cost_limit
  from public.keys k
  where k.id = gateway_fetch_request_context_without_workspace_budget.api_key_id
  limit 1;

  if v_key_active is null then
    raise exception using errcode = '22023', message = 'api_key_not_found', detail = 'key id does not exist';
  end if;
  if not v_key_team_ok then
    raise exception using errcode = '22023', message = 'api_key_wrong_team', detail = 'key does not belong to provided workspace_id';
  end if;
  if not v_key_active then
    raise exception using errcode = '22023', message = 'api_key_inactive', detail = 'key status is not active';
  end if;

  key_status := jsonb_build_object('ok', true, 'mode', 'first_party');
  if coalesce(v_workspace_restricted, false) then
    key_status := jsonb_build_object('ok', false, 'mode', 'first_party', 'reason', 'workspace_restricted');
  end if;

  -- credit check
  credit_status :=
    coalesce((
      select case
        when greatest(coalesce(w.balance_nanos, 0)::bigint - coalesce(w.reserved_nanos, 0)::bigint, 0) >= min_balance_nanos then
          jsonb_build_object(
            'ok', true,
            'balance_nanos', greatest(coalesce(w.balance_nanos, 0)::bigint - coalesce(w.reserved_nanos, 0)::bigint, 0),
            'raw_balance_nanos', coalesce(w.balance_nanos, 0)::bigint,
            'reserved_nanos', coalesce(w.reserved_nanos, 0)::bigint,
            'available_nanos', greatest(coalesce(w.balance_nanos, 0)::bigint - coalesce(w.reserved_nanos, 0)::bigint, 0)
          )
        else
          jsonb_build_object(
            'ok', false,
            'reason', 'insufficient_funds',
            'balance_nanos', greatest(coalesce(w.balance_nanos, 0)::bigint - coalesce(w.reserved_nanos, 0)::bigint, 0),
            'raw_balance_nanos', coalesce(w.balance_nanos, 0)::bigint,
            'reserved_nanos', coalesce(w.reserved_nanos, 0)::bigint,
            'available_nanos', greatest(coalesce(w.balance_nanos, 0)::bigint - coalesce(w.reserved_nanos, 0)::bigint, 0)
          )
      end
      from public.wallets w
      where w.workspace_id = gateway_fetch_request_context_without_workspace_budget.workspace_id
      limit 1
    ), jsonb_build_object('ok', false, 'reason', 'wallet_missing'));

  -- per-key limits (requests + cost)
  -- Unlimited keys need no history read. Unknown telemetry stays NULL.
  if greatest(v_day_req_limit, v_wk_req_limit, v_mo_req_limit,
      v_day_cost_limit, v_wk_cost_limit, v_mo_cost_limit) > 0 then
  select
    count(*) filter (where gr.served and gr.at >= day_start)                    as used_day_reqs,
    count(*) filter (where gr.served and gr.at >= week_start)                   as used_wk_reqs,
    count(*) filter (where gr.served and gr.at >= month_start)                  as used_mo_reqs,
    coalesce(sum(gr.nanos) filter (where gr.at >= day_start), 0)::bigint   as used_day_cost,
    coalesce(sum(gr.nanos) filter (where gr.at >= week_start), 0)::bigint  as used_wk_cost,
    coalesce(sum(gr.nanos) filter (where gr.at >= month_start), 0)::bigint as used_mo_cost
  into
    used_day_reqs, used_wk_reqs, used_mo_reqs,
    used_day_cost, used_wk_cost, used_mo_cost
  -- The key's usage (private.key_spend_items): successful requests count as requests and cost,
  -- charged ones that did not succeed and money movements as cost only.
  from private.key_spend_items(gateway_fetch_request_context_without_workspace_budget.workspace_id, least(week_start, month_start), array[gateway_fetch_request_context_without_workspace_budget.api_key_id]) gr;
  end if;

  if v_soft_blocked then
    within_limits := false;
    limit_reason := 'key_limit_soft_blocked';
    limit_metric := 'soft_blocked';
  end if;
  if within_limits and v_day_req_limit > 0 and used_day_reqs >= v_day_req_limit then
    within_limits := false;
    limit_reason := 'daily_request_limit_reached';
    limit_window := 'daily';
    limit_metric := 'requests';
    current_value := used_day_reqs;
    limit_value := v_day_req_limit;
    limit_reset_at := day_start + interval '1 day';
  end if;
  if within_limits and v_wk_req_limit > 0 and used_wk_reqs >= v_wk_req_limit then
    within_limits := false;
    limit_reason := 'weekly_request_limit_reached';
    limit_window := 'weekly';
    limit_metric := 'requests';
    current_value := used_wk_reqs;
    limit_value := v_wk_req_limit;
    limit_reset_at := week_start + interval '1 week';
  end if;
  if within_limits and v_mo_req_limit > 0 and used_mo_reqs >= v_mo_req_limit then
    within_limits := false;
    limit_reason := 'monthly_request_limit_reached';
    limit_window := 'monthly';
    limit_metric := 'requests';
    current_value := used_mo_reqs;
    limit_value := v_mo_req_limit;
    limit_reset_at := month_start + interval '1 month';
  end if;
  if within_limits and v_day_cost_limit > 0 and used_day_cost >= v_day_cost_limit then
    within_limits := false;
    limit_reason := 'daily_cost_limit_reached';
    limit_window := 'daily';
    limit_metric := 'cost';
    current_value := used_day_cost;
    limit_value := v_day_cost_limit;
    limit_reset_at := day_start + interval '1 day';
  end if;
  if within_limits and v_wk_cost_limit > 0 and used_wk_cost >= v_wk_cost_limit then
    within_limits := false;
    limit_reason := 'weekly_cost_limit_reached';
    limit_window := 'weekly';
    limit_metric := 'cost';
    current_value := used_wk_cost;
    limit_value := v_wk_cost_limit;
    limit_reset_at := week_start + interval '1 week';
  end if;
  if within_limits and v_mo_cost_limit > 0 and used_mo_cost >= v_mo_cost_limit then
    within_limits := false;
    limit_reason := 'monthly_cost_limit_reached';
    limit_window := 'monthly';
    limit_metric := 'cost';
    current_value := used_mo_cost;
    limit_value := v_mo_cost_limit;
    limit_reset_at := month_start + interval '1 month';
  end if;

  key_limit_status :=
    jsonb_build_object(
      'ok', within_limits,
      'reason', limit_reason,
      'limit_window', limit_window,
      'limit_metric', limit_metric,
      'current_value', current_value,
      'limit_value', limit_value,
      'reset_at', to_jsonb(limit_reset_at),
      'now', to_jsonb(now_utc),
      'buckets', jsonb_build_object(
        'daily', jsonb_build_object(
          'window_start', to_jsonb(day_start),
          'requests_used', used_day_reqs,
          'requests_limit', v_day_req_limit,
          'cost_used_nanos', used_day_cost,
          'cost_limit_nanos', v_day_cost_limit
        ),
        'weekly', jsonb_build_object(
          'window_start', to_jsonb(week_start),
          'requests_used', used_wk_reqs,
          'requests_limit', v_wk_req_limit,
          'cost_used_nanos', used_wk_cost,
          'cost_limit_nanos', v_wk_cost_limit
        ),
        'monthly', jsonb_build_object(
          'window_start', to_jsonb(month_start),
          'requests_used', used_mo_reqs,
          'requests_limit', v_mo_req_limit,
          'cost_used_nanos', used_mo_cost,
          'cost_limit_nanos', v_mo_cost_limit
        )
      )
    );

  -- ============================================================================
  -- TEAM & KEY ENRICHMENT (Wide Event Context for Observability)
  -- Purpose: Gather user/team context for comprehensive logging (loggingsucks.com pattern)
  -- ============================================================================
  -- Team metadata & wallet
  select
    t.created_at,
    coalesce(t.tier, 'basic'),
    greatest(coalesce(w.balance_nanos, 0)::bigint - coalesce(w.reserved_nanos, 0)::bigint, 0),
    coalesce(w.reserved_nanos, 0)::bigint
  into
    team_created_at,
    team_tier,
    team_balance_nanos,
    team_reserved_nanos
  from public.workspaces t
  left join public.wallets w on w.workspace_id = t.id
  where t.id = gateway_fetch_request_context_without_workspace_budget.workspace_id
  limit 1;

  -- Historical analytics belong in reporting, not request admission.
  -- Leave their enrichment fields NULL instead of scanning lifetime logs.

  -- Calculate tier using calendar-month qualification + lock-window grace.
  -- Function maintains team tier/counters in database when state changes.
  team_tier := calculate_tier_with_grace(gateway_fetch_request_context_without_workspace_budget.workspace_id, team_spend_30d_nanos);

  team_enrichment := jsonb_build_object(
    'tier', team_tier,
    'created_at', to_jsonb(team_created_at),
    'account_age_days', extract(epoch from (now_utc - team_created_at)) / 86400,
    'balance_nanos', team_balance_nanos,
    'available_nanos', team_balance_nanos,
    'reserved_nanos', team_reserved_nanos,
    'balance_usd', round((team_balance_nanos::numeric / 1000000000.0)::numeric, 2),
    'balance_is_low', team_balance_nanos < min_balance_nanos,
    'total_requests', team_total_requests,
    'total_spend_nanos', team_total_spend_nanos,
    'total_spend_usd', round((team_total_spend_nanos::numeric / 1000000000.0)::numeric, 2),
    'spend_24h_nanos', team_spend_24h_nanos,
    'spend_24h_usd', round((team_spend_24h_nanos::numeric / 1000000000.0)::numeric, 4),
    'spend_7d_nanos', team_spend_7d_nanos,
    'spend_7d_usd', round((team_spend_7d_nanos::numeric / 1000000000.0)::numeric, 2),
    'spend_30d_nanos', team_spend_30d_nanos,
    'spend_30d_usd', round((team_spend_30d_nanos::numeric / 1000000000.0)::numeric, 2),
    'requests_1h', team_requests_1h,
    'requests_24h', team_requests_24h
  );

  -- Key metadata & aggregates
  select
    k.name,
    k.created_at
  into
    key_name,
    key_created_at
  from public.keys k
  where k.id = gateway_fetch_request_context_without_workspace_budget.api_key_id
  limit 1;

  -- Lifetime key analytics are not required to authenticate or enforce limits.

  key_enrichment := jsonb_build_object(
    'name', key_name,
    'created_at', to_jsonb(key_created_at),
    'key_age_days', extract(epoch from (now_utc - key_created_at)) / 86400,
    'total_requests', key_total_requests,
    'total_spend_nanos', key_total_spend_nanos,
    'total_spend_usd', round((key_total_spend_nanos::numeric / 1000000000.0)::numeric, 2),
    'requests_today', used_day_reqs,
    'spend_today_nanos', used_day_cost,
    'spend_today_usd', round((used_day_cost::numeric / 1000000000.0)::numeric, 4),
    'daily_limit_pct', case
      when v_day_req_limit > 0 then round((used_day_reqs::numeric / v_day_req_limit::numeric * 100)::numeric, 1)
      else null
    end
  );

  -- provider candidates (BYOK) + pricing, fully qualifying params
  with provider_rows as (
    select distinct on (m.provider_api_model_id)
      m.provider_api_model_id,
      m.provider_id,
      m.api_model_id,
      m.provider_model_slug, coalesce((select route.metadata -> 'availability' from public.v2_model_provider_routes route where route.provider_model_id = m.provider_api_model_id and jsonb_typeof(route.metadata -> 'availability') = 'object' and (route.metadata -> 'availability' ->> 'mode') in ('allowlist', 'blocklist') and jsonb_typeof(route.metadata -> 'availability' -> 'countries') = 'array'), p.metadata -> 'availability') as availability,
      m.routing_status as model_status,
      coalesce((m.metadata->>'external_routing_override')::boolean, false) as external_routing_override,
      m.input_modalities,
      m.output_modalities,
      p.prompt_training_policy,
      p.data_policy_tier,
      p.data_policy_confidence,
      p.data_policy_contract_mode,
	  p.data_policy_variant,
      c.status as capability_status,
      coalesce(c.params,'{}'::jsonb) || jsonb_strip_nulls(jsonb_build_object('data_policy',public.resolve_catalog_data_policy(m.provider_api_model_id,c.capability_id))) as capability_params,
      c.max_input_tokens,
      c.max_output_tokens
    from (select provider_model_id as provider_api_model_id, provider_slug as provider_id, model_slug as api_model_id, model_slug as model_id, provider_model_slug, routing_enabled as is_active_gateway, status as routing_status, input_modalities, output_modalities, context_length, max_output_tokens, effective_from, effective_to, created_at, updated_at, metadata from public.v2_model_provider_routes) m
    join (select model_slug as model_id, lab_slug as organisation_id, name, description, status, hidden, announced_at as announcement_date, released_at as release_date, deprecated_at as deprecation_date, retired_at as retirement_date, previous_model_slug as previous_model_id, input_modalities as input_types, output_modalities as output_types, metadata, created_at, updated_at from public.v2_models) dm
      on dm.model_id = coalesce(m.model_id, m.api_model_id)
    join public.v2_providers p
      on p.provider_slug = m.provider_id
    join (select provider_model_id as provider_api_model_id, capability_id, status, params, max_input_tokens, max_output_tokens, effective_from, effective_to, created_at, updated_at from public.v2_route_capabilities) c
      on c.provider_api_model_id = m.provider_api_model_id
    where m.api_model_id = resolved_model
      and coalesce(dm.hidden, false) = false
      and (dm.status is null or lower(dm.status) in ('active', 'available', 'deprecated', 'retired'))
      and c.capability_id = gateway_fetch_request_context_without_workspace_budget.endpoint
      and c.status in ('active', 'degraded', 'deranked', 'deranked_lvl1', 'deranked_lvl2', 'deranked_lvl3')
      and m.is_active_gateway
      and (
        p.status <> 'external'
        or coalesce((m.metadata->>'external_routing_override')::boolean, false)
      )
      and (m.effective_from is null or m.effective_from <= now() at time zone 'utc')
      and (m.effective_to   is null or (now() at time zone 'utc') < m.effective_to)
    order by m.provider_api_model_id, coalesce(c.updated_at, c.created_at) desc
  )
  select
    coalesce(
      jsonb_agg(
        jsonb_build_object(
          'provider_id', pr.provider_id,
          'api_model_id', pr.api_model_id,
          'pricing_key', pr.provider_id,
          'provider_model_slug', pr.provider_model_slug, 'availability', pr.availability,
          'model_status', pr.model_status,
          'external_routing_override', pr.external_routing_override,
          'input_modalities', pr.input_modalities,
          'output_modalities', pr.output_modalities,
          'prompt_training_policy', coalesce(pr.prompt_training_policy, 'unknown'),
          'data_policy_tier', coalesce(pr.data_policy_tier, 'unknown'),
          'data_policy_confidence', coalesce(pr.data_policy_confidence, 'unknown'),
          'data_policy_contract_mode', coalesce(pr.data_policy_contract_mode, 'none'),
		  'data_policy_variant', coalesce(pr.data_policy_variant, 'standard'),
          'capability_status', pr.capability_status,
          'capability_params', coalesce(pr.capability_params, '{}'::jsonb),
          'max_input_tokens', pr.max_input_tokens,
          'max_output_tokens', pr.max_output_tokens,
          'supports_endpoint', true,
          'base_weight', 1,
          'byok_meta', coalesce((
            select jsonb_agg(
              jsonb_build_object(
                'provider_id', bk.provider_id,
                'id', bk.id,
                'name', bk.name,
                'fingerprint_sha256', bk.fingerprint_sha256,
                'key_version', bk.key_version,
                'always_use', bk.always_use
              )
            )
            from public.byok_keys bk
            where bk.workspace_id    = gateway_fetch_request_context_without_workspace_budget.workspace_id
              and bk.provider_id = pr.provider_id
              and bk.enabled     = true
          ), '[]'::jsonb)
        )
      ), '[]'::jsonb
    ) as provider_payload,
    coalesce(
      jsonb_object_agg(
        pr.provider_id,
        (
          with rules as (
            select r.*
            from (select meter.sku_meter_id::text as rule_id, route.provider_slug as provider_id, route.model_slug as api_model_id, route.provider_slug || ':' || route.model_slug || ':' || sku.operation as model_key, sku.operation as capability_id, coalesce(sku.service_tier_slug, 'standard') as pricing_plan, meter.meter_key as meter, meter.unit, meter.unit_quantity as unit_size, meter.price_nanos / 1000000000.0 as price_per_unit, coalesce(nullif(meter.metadata->>'included_quantity', '')::numeric, nullif(sku.metadata->>'included_quantity', '')::numeric, 0) as included_quantity, sku.currency, coalesce(nullif(meter.metadata->>'priority', '')::integer, meter.meter_order, 100) as priority, sku.effective_from, sku.effective_to, coalesce(sku.metadata->'match', meter.metadata->'match', '[]'::jsonb) as match, coalesce(sku.metadata->>'billing_timestamp_basis', 'request_start') as billing_timestamp_basis, coalesce(sku.metadata->'time_windows', '[]'::jsonb) as time_windows, greatest(sku.updated_at, meter.updated_at) as updated_at from public.v2_pricing_skus sku join public.v2_model_provider_routes route on route.provider_model_id = sku.provider_model_id join public.v2_pricing_sku_meters meter on meter.sku_id = sku.sku_id where sku.status = 'active' and meter.billable) r
            -- TODO: Redesign pricing selection to key on provider_api_model_id or
            -- explicit variant metadata so provider-only SKUs (for example CrofAI
            -- precision tiers) can share a parent internal model without forcing
            -- distinct api_model_id values just to preserve pricing separation.
            where r.model_key =
              pr.provider_id || ':' || resolved_model || ':' || gateway_fetch_request_context_without_workspace_budget.endpoint
              and r.capability_id = gateway_fetch_request_context_without_workspace_budget.endpoint
              and (r.effective_from is null or r.effective_from <= now() at time zone 'utc')
              and (r.effective_to   is null or (now() at time zone 'utc') < r.effective_to)
          ),
          ordered_rules as (
            select
              jsonb_agg(
                jsonb_build_object(
                  'id', r.rule_id,
                  'pricing_plan', r.pricing_plan,
                  'meter', r.meter,
                  'unit', r.unit,
                  'unit_size', r.unit_size,
                  'price_per_unit', r.price_per_unit,
                  'included_quantity', r.included_quantity,
                  'currency', r.currency,
                  'match', r.match,
                  'priority', r.priority,
                  'billing_timestamp_basis', coalesce(r.billing_timestamp_basis, 'request_start'),
                  'time_windows', coalesce(r.time_windows, '[]'::jsonb)
                )
                order by r.priority desc, coalesce(r.effective_from, now() at time zone 'utc') desc
              ) as items,
              max(r.updated_at) as version_ts,
              min(r.effective_from) as effective_from,
              min(r.effective_to) as effective_to
            from rules r
          )
          select jsonb_build_object(
            'provider', pr.provider_id,
            'model', resolved_model,
            'endpoint', gateway_fetch_request_context_without_workspace_budget.endpoint,
            'effective_from', to_jsonb(o.effective_from),
            'effective_to',   to_jsonb(o.effective_to),
            'currency', 'USD',
            'version', to_jsonb(o.version_ts),
            'rules', coalesce(o.items, '[]'::jsonb)
          )
          from ordered_rules o
        )
      ),
      '{}'::jsonb
    ) as pricing_payload
  into providers, pricing
  from provider_rows pr;

  return jsonb_build_object(
    'workspace_id', gateway_fetch_request_context_without_workspace_budget.workspace_id,
    'resolved_model', resolved_model,
    'preset', preset_data,
    'key_ok', key_status,
    'key_limit_ok', key_limit_status,
    'credit_ok', credit_status,
    'providers', providers,
    'pricing', pricing,
    'team_enrichment', team_enrichment,
    'key_enrichment', key_enrichment
  );
end;

$function$;

GRANT EXECUTE ON FUNCTION "public"."gateway_fetch_request_context_without_workspace_budget"(uuid, text, text, uuid) TO "service_role";

REVOKE ALL ON FUNCTION "public"."gateway_fetch_request_context_without_workspace_budget"(uuid, text, text, uuid) FROM "postgres";

GRANT EXECUTE ON FUNCTION "public"."gateway_fetch_request_context_without_workspace_budget"(uuid, text, text, uuid) TO "postgres";

REVOKE ALL ON FUNCTION "public"."gateway_fetch_request_context_without_workspace_budget"(uuid, text, text, uuid) FROM PUBLIC, "anon", "authenticated";

-- 7. Database backstop: whichever role or route writes, a restricted workspace cannot be
--    deleted and gets no new keys, management keys, provider keys, invites or join requests,
--    inserted or moved in by changing workspace_id. Staff unrestrict a workspace before
--    deleting it. Revoking existing keys stays allowed.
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
  -- restricted workspace cannot be deleted (staff unrestrict it first), and no key, management
  -- key, provider key, invite or join request can be added to it, whether inserted or moved in
  -- from another workspace (UPDATE OF workspace_id). Revoking or deleting existing keys stays
  -- allowed.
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

CREATE OR REPLACE TRIGGER refuse_restricted_workspace_insert
  BEFORE INSERT ON public.keys
  FOR EACH ROW
  EXECUTE FUNCTION private.refuse_restricted_workspace_write();

CREATE OR REPLACE TRIGGER refuse_restricted_workspace_move
  BEFORE UPDATE OF workspace_id ON public.keys
  FOR EACH ROW
  WHEN ((old.workspace_id IS DISTINCT FROM new.workspace_id))
  EXECUTE FUNCTION private.refuse_restricted_workspace_write();

CREATE OR REPLACE TRIGGER refuse_restricted_workspace_insert
  BEFORE INSERT ON public.management_keys
  FOR EACH ROW
  EXECUTE FUNCTION private.refuse_restricted_workspace_write();

CREATE OR REPLACE TRIGGER refuse_restricted_workspace_move
  BEFORE UPDATE OF workspace_id ON public.management_keys
  FOR EACH ROW
  WHEN ((old.workspace_id IS DISTINCT FROM new.workspace_id))
  EXECUTE FUNCTION private.refuse_restricted_workspace_write();

CREATE OR REPLACE TRIGGER refuse_restricted_workspace_insert
  BEFORE INSERT ON public.byok_keys
  FOR EACH ROW
  EXECUTE FUNCTION private.refuse_restricted_workspace_write();

CREATE OR REPLACE TRIGGER refuse_restricted_workspace_move
  BEFORE UPDATE OF workspace_id ON public.byok_keys
  FOR EACH ROW
  WHEN ((old.workspace_id IS DISTINCT FROM new.workspace_id))
  EXECUTE FUNCTION private.refuse_restricted_workspace_write();

CREATE OR REPLACE TRIGGER refuse_restricted_workspace_insert
  BEFORE INSERT ON public.workspace_invites
  FOR EACH ROW
  EXECUTE FUNCTION private.refuse_restricted_workspace_write();

CREATE OR REPLACE TRIGGER refuse_restricted_workspace_move
  BEFORE UPDATE OF workspace_id ON public.workspace_invites
  FOR EACH ROW
  WHEN ((old.workspace_id IS DISTINCT FROM new.workspace_id))
  EXECUTE FUNCTION private.refuse_restricted_workspace_write();

CREATE OR REPLACE TRIGGER refuse_restricted_workspace_insert
  BEFORE INSERT ON public.workspace_join_requests
  FOR EACH ROW
  EXECUTE FUNCTION private.refuse_restricted_workspace_write();

CREATE OR REPLACE TRIGGER refuse_restricted_workspace_move
  BEFORE UPDATE OF workspace_id ON public.workspace_join_requests
  FOR EACH ROW
  WHEN ((old.workspace_id IS DISTINCT FROM new.workspace_id))
  EXECUTE FUNCTION private.refuse_restricted_workspace_write();

CREATE OR REPLACE TRIGGER refuse_restricted_workspace_delete
  BEFORE DELETE ON public.workspaces
  FOR EACH ROW
  EXECUTE FUNCTION private.refuse_restricted_workspace_write();

-- 8. Deleting a team: the restriction check and every delete run in one transaction under the
--    workspace row lock, so a restriction landing mid-way can't leave members, invites or join
--    requests deleted while the workspace itself is refused.
CREATE OR REPLACE FUNCTION public.delete_owned_team_workspace (
  p_workspace_id uuid,
  p_user_id      uuid
)
  RETURNS text
  LANGUAGE plpgsql
  SECURITY DEFINER
  SET search_path TO ''
  AS $function$
declare
  v_default_workspace_id uuid;
  v_owner_user_id uuid;
  v_restricted_at timestamp with time zone;
  v_balance_nanos bigint;
  v_reserved_nanos bigint;
begin
  -- Deletes a team the caller owns, its members, invites and join requests, in one transaction.
  -- Returns 'deleted', or why not: 'personal_workspace', 'not_found', 'owner_required',
  -- 'workspace_restricted' or 'workspace_has_outstanding_balance' (nothing changes then).
  if p_workspace_id is null or p_user_id is null then
    raise exception using errcode = '22023', message = 'invalid_workspace_delete';
  end if;

  select u.default_workspace_id into v_default_workspace_id
  from public.users u
  where u.user_id = p_user_id;
  if v_default_workspace_id = p_workspace_id then
    return 'personal_workspace';
  end if;

  -- The same row lock public.set_workspace_restriction takes: a restriction either commits
  -- before this check or waits until the delete has committed or rolled back as a whole.
  select w.owner_user_id, w.restricted_at into v_owner_user_id, v_restricted_at
  from public.workspaces w
  where w.id = p_workspace_id
  for update;
  if not found then
    return 'not_found';
  end if;
  if v_owner_user_id is distinct from p_user_id then
    return 'owner_required';
  end if;
  if v_restricted_at is not null then
    return 'workspace_restricted';
  end if;

  -- A workspace that owes money or has credits on hold is kept until the balance is settled.
  select wl.balance_nanos, wl.reserved_nanos into v_balance_nanos, v_reserved_nanos
  from public.wallets wl
  where wl.workspace_id = p_workspace_id;
  if coalesce(v_balance_nanos, 0) < 0 or coalesce(v_reserved_nanos, 0) > 0 then
    return 'workspace_has_outstanding_balance';
  end if;

  delete from public.workspace_members wm where wm.workspace_id = p_workspace_id;
  delete from public.workspace_invites wi where wi.workspace_id = p_workspace_id;
  delete from public.workspace_join_requests wj where wj.workspace_id = p_workspace_id;
  delete from public.workspaces w where w.id = p_workspace_id;
  return 'deleted';
end;
$function$;

COMMENT ON FUNCTION "public"."delete_owned_team_workspace"(uuid, uuid) IS 'Deletes a team workspace the given user owns, with its members, invites and join requests, in one transaction under the workspace row lock. Refuses personal, restricted and owing workspaces. Service role only (web-api checks the session).';

REVOKE ALL ON FUNCTION "public"."delete_owned_team_workspace"(uuid, uuid) FROM PUBLIC, "anon", "authenticated";

REVOKE ALL ON FUNCTION "public"."delete_owned_team_workspace"(uuid, uuid) FROM "postgres";

GRANT EXECUTE ON FUNCTION "public"."delete_owned_team_workspace"(uuid, uuid) TO "postgres";

GRANT EXECUTE ON FUNCTION "public"."delete_owned_team_workspace"(uuid, uuid) TO "service_role";
