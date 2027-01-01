-- Safety retention: a data-policy tier between private and logs.
--
-- A "safety" provider keeps API prompts and outputs only for abuse or safety monitoring (or legal
-- compliance), for a stated maximum period, and does not train on them. Before this, those providers
-- were rated "logs" next to providers that keep prompts for unstated reasons.
--
-- Routing (apps/api workspacePolicy.ts):
-- * "Allow prompt logging" off drops "logs" routes but not "safety" routes.
-- * privacy_enable_safety_retention off drops "safety" routes. Default on.
-- * "ZDR only" drops "safety" routes unless privacy_zdr_allow_safety_retention is on. Default off.
--
-- Both settings are added to workspace_guardrails (the baseline guardrail the gateway reads) and to
-- the workspace_settings columns it mirrors, and the two baseline sync functions carry them.

ALTER TABLE "public"."v2_providers" DROP CONSTRAINT IF EXISTS "v2_providers_data_policy_tier_check";
ALTER TABLE "public"."v2_providers"
  ADD CONSTRAINT "v2_providers_data_policy_tier_check"
  CHECK (data_policy_tier = ANY (ARRAY['unknown'::text, 'private'::text, 'safety'::text, 'logs'::text, 'trains'::text]));

ALTER TABLE "public"."workspace_guardrails"
  ADD COLUMN IF NOT EXISTS "privacy_enable_safety_retention" boolean NOT NULL DEFAULT true,
  ADD COLUMN IF NOT EXISTS "privacy_zdr_allow_safety_retention" boolean NOT NULL DEFAULT false;

COMMENT ON COLUMN "public"."workspace_guardrails"."privacy_enable_safety_retention" IS 'Whether routes whose provider keeps prompts only for safety monitoring (data_policy_tier safety) may be used.';
COMMENT ON COLUMN "public"."workspace_guardrails"."privacy_zdr_allow_safety_retention" IS 'With privacy_zdr_only on, whether safety-retention routes may also be used.';

-- Rate and spend guardrails carry no privacy rules, so they keep the neutral values (as the
-- existing kind checks already require for the other privacy columns).
ALTER TABLE "public"."workspace_guardrails" DROP CONSTRAINT IF EXISTS "workspace_guardrails_rate_kind_check";
ALTER TABLE "public"."workspace_guardrails" ADD CONSTRAINT "workspace_guardrails_rate_kind_check" CHECK ((((kind = 'rate'::text) AND (num_nonnulls(rate_requests_per_minute, rate_tokens_per_minute, rate_concurrent_requests) > 0) AND privacy_enable_paid_may_train AND privacy_enable_free_may_train AND privacy_enable_free_may_publish_prompts AND privacy_enable_input_output_logging AND (NOT privacy_zdr_only) AND privacy_enable_safety_retention AND (NOT privacy_zdr_allow_safety_retention) AND (provider_restriction_mode = 'none'::text) AND (model_restriction_mode = 'none'::text) AND (NOT prompt_injection_enabled) AND (NOT sensitive_info_enabled)) OR ((kind <> 'rate'::text) AND (num_nonnulls(rate_requests_per_minute, rate_tokens_per_minute, rate_concurrent_requests, rate_counting) = 0) AND (NOT rate_fail_closed))));
ALTER TABLE "public"."workspace_guardrails" DROP CONSTRAINT IF EXISTS "workspace_guardrails_spend_kind_check";
ALTER TABLE "public"."workspace_guardrails" ADD CONSTRAINT "workspace_guardrails_spend_kind_check" CHECK ((((kind = 'spend'::text) AND (num_nonnulls(spend_limit_nanos, spend_period, spend_action, spend_counting) = 4) AND privacy_enable_paid_may_train AND privacy_enable_free_may_train AND privacy_enable_free_may_publish_prompts AND privacy_enable_input_output_logging AND (NOT privacy_zdr_only) AND privacy_enable_safety_retention AND (NOT privacy_zdr_allow_safety_retention) AND (provider_restriction_mode = 'none'::text) AND (model_restriction_mode = 'none'::text) AND (NOT prompt_injection_enabled) AND (NOT sensitive_info_enabled)) OR ((kind <> 'spend'::text) AND (num_nonnulls(spend_limit_nanos, spend_period, spend_action, spend_counting) = 0))));

ALTER TABLE "public"."workspace_settings"
  ADD COLUMN IF NOT EXISTS "privacy_enable_safety_retention" boolean NOT NULL DEFAULT true,
  ADD COLUMN IF NOT EXISTS "privacy_zdr_allow_safety_retention" boolean NOT NULL DEFAULT false;

CREATE OR REPLACE FUNCTION private.ensure_workspace_baseline_guardrail (
  p_workspace_id uuid
)
  RETURNS uuid
  LANGUAGE plpgsql
  SECURITY DEFINER
  SET search_path TO ''
  AS $function$
-- The workspace's baseline guardrail, created on first use: an access guardrail holding the
-- workspace-wide rules the Privacy page edits, assigned to the whole workspace. A new baseline starts
-- from the workspace_settings privacy and restriction columns (defaults when there is no row), so
-- creating it never changes what the gateway enforces. Safe under concurrent first saves: the
-- partial unique index allows one baseline per workspace, and the loser of a race reads the winner's.
declare
  v_id uuid;
begin
  select g.id into v_id
  from public.workspace_guardrails g
  where g.workspace_id = p_workspace_id
    and g.is_workspace_baseline;

  if v_id is null then
    insert into public.workspace_guardrails (
      workspace_id, name, description, kind, enabled, is_workspace_baseline,
      privacy_enable_paid_may_train, privacy_enable_free_may_train, privacy_enable_free_may_publish_prompts,
      privacy_enable_input_output_logging, privacy_zdr_only,
      privacy_enable_safety_retention, privacy_zdr_allow_safety_retention,
      provider_restriction_mode, provider_restriction_provider_ids, provider_restriction_enforce_allowed,
      model_restriction_mode, allowed_api_model_ids)
    select
      p_workspace_id, 'Workspace baseline', 'Workspace-wide data and routing rules, set under Settings, Privacy.', 'access', true, true,
      coalesce(s.privacy_enable_paid_may_train, true), coalesce(s.privacy_enable_free_may_train, true),
      coalesce(s.privacy_enable_free_may_publish_prompts, true), coalesce(s.privacy_enable_input_output_logging, true),
      coalesce(s.privacy_zdr_only, false),
      coalesce(s.privacy_enable_safety_retention, true), coalesce(s.privacy_zdr_allow_safety_retention, false),
      coalesce(s.provider_restriction_mode, 'none'), coalesce(s.provider_restriction_provider_ids, '{}'),
      coalesce(s.provider_restriction_enforce_allowed, false),
      coalesce(s.model_restriction_mode, 'none'), coalesce(s.model_restriction_model_ids, '{}')
    from (select 1) as one
    left join public.workspace_settings s on s.workspace_id = p_workspace_id
    on conflict (workspace_id) where is_workspace_baseline do nothing
    returning id into v_id;

    if v_id is null then
      select g.id into v_id
      from public.workspace_guardrails g
      where g.workspace_id = p_workspace_id
        and g.is_workspace_baseline;
    end if;
  end if;

  insert into public.workspace_guardrail_assignments (workspace_id, guardrail_id, target_type, target_id)
  values (p_workspace_id, v_id, 'workspace', null)
  on conflict do nothing;

  return v_id;
end;
$function$;

COMMENT ON FUNCTION "private"."ensure_workspace_baseline_guardrail"(uuid) IS 'Returns the workspace''s baseline guardrail, creating it (from the workspace_settings privacy and restriction columns) and its workspace assignment when missing.';

REVOKE ALL ON FUNCTION "private"."ensure_workspace_baseline_guardrail"(uuid) FROM PUBLIC;

REVOKE ALL ON FUNCTION "private"."ensure_workspace_baseline_guardrail"(uuid) FROM "postgres";

GRANT EXECUTE ON FUNCTION "private"."ensure_workspace_baseline_guardrail"(uuid) TO "postgres";

CREATE OR REPLACE FUNCTION private.sync_workspace_baseline_guardrail()
  RETURNS TRIGGER
  LANGUAGE plpgsql
  SECURITY DEFINER
  SET search_path TO ''
  AS $function$
-- Keeps a workspace's baseline guardrail and the privacy and restriction columns of its
-- workspace_settings row equal, in both directions, while those columns still exist (dropping them is
-- a later, separately confirmed step). The gateway reads the baseline; older code may still read or
-- write the columns:
-- * workspace_guardrails (the baseline changed): copy its values to workspace_settings, creating the
--   row if needed. allowed_api_model_ids is stored there as model_restriction_model_ids.
-- * workspace_settings (code that still writes the columns): copy the values to the baseline, and
--   create the baseline when the workspace has none and the values restrict anything.
-- Each direction writes only values that differ, so the write it causes in the other table changes
-- nothing there and the pair settles after one hop.
begin
  if tg_table_name = 'workspace_guardrails' then
    insert into public.workspace_settings as s (
      workspace_id,
      privacy_enable_paid_may_train, privacy_enable_free_may_train, privacy_enable_free_may_publish_prompts,
      privacy_enable_input_output_logging, privacy_zdr_only,
      privacy_enable_safety_retention, privacy_zdr_allow_safety_retention,
      provider_restriction_mode, provider_restriction_provider_ids, provider_restriction_enforce_allowed,
      model_restriction_mode, model_restriction_model_ids)
    values (
      new.workspace_id,
      new.privacy_enable_paid_may_train, new.privacy_enable_free_may_train, new.privacy_enable_free_may_publish_prompts,
      new.privacy_enable_input_output_logging, new.privacy_zdr_only,
      new.privacy_enable_safety_retention, new.privacy_zdr_allow_safety_retention,
      new.provider_restriction_mode, new.provider_restriction_provider_ids, new.provider_restriction_enforce_allowed,
      new.model_restriction_mode, new.allowed_api_model_ids)
    on conflict (workspace_id) do update set
      privacy_enable_paid_may_train = excluded.privacy_enable_paid_may_train,
      privacy_enable_free_may_train = excluded.privacy_enable_free_may_train,
      privacy_enable_free_may_publish_prompts = excluded.privacy_enable_free_may_publish_prompts,
      privacy_enable_input_output_logging = excluded.privacy_enable_input_output_logging,
      privacy_zdr_only = excluded.privacy_zdr_only,
      privacy_enable_safety_retention = excluded.privacy_enable_safety_retention,
      privacy_zdr_allow_safety_retention = excluded.privacy_zdr_allow_safety_retention,
      provider_restriction_mode = excluded.provider_restriction_mode,
      provider_restriction_provider_ids = excluded.provider_restriction_provider_ids,
      provider_restriction_enforce_allowed = excluded.provider_restriction_enforce_allowed,
      model_restriction_mode = excluded.model_restriction_mode,
      model_restriction_model_ids = excluded.model_restriction_model_ids,
      updated_at = now()
    where (
      s.privacy_enable_paid_may_train, s.privacy_enable_free_may_train, s.privacy_enable_free_may_publish_prompts,
      s.privacy_enable_input_output_logging, s.privacy_zdr_only,
      s.privacy_enable_safety_retention, s.privacy_zdr_allow_safety_retention,
      s.provider_restriction_mode, s.provider_restriction_provider_ids, s.provider_restriction_enforce_allowed,
      s.model_restriction_mode, s.model_restriction_model_ids
    ) is distinct from (
      excluded.privacy_enable_paid_may_train, excluded.privacy_enable_free_may_train, excluded.privacy_enable_free_may_publish_prompts,
      excluded.privacy_enable_input_output_logging, excluded.privacy_zdr_only,
      excluded.privacy_enable_safety_retention, excluded.privacy_zdr_allow_safety_retention,
      excluded.provider_restriction_mode, excluded.provider_restriction_provider_ids, excluded.provider_restriction_enforce_allowed,
      excluded.model_restriction_mode, excluded.model_restriction_model_ids
    );
    return null;
  end if;

  -- workspace_settings
  update public.workspace_guardrails g set
    privacy_enable_paid_may_train = new.privacy_enable_paid_may_train,
    privacy_enable_free_may_train = new.privacy_enable_free_may_train,
    privacy_enable_free_may_publish_prompts = new.privacy_enable_free_may_publish_prompts,
    privacy_enable_input_output_logging = new.privacy_enable_input_output_logging,
    privacy_zdr_only = new.privacy_zdr_only,
    privacy_enable_safety_retention = new.privacy_enable_safety_retention,
    privacy_zdr_allow_safety_retention = new.privacy_zdr_allow_safety_retention,
    provider_restriction_mode = new.provider_restriction_mode,
    provider_restriction_provider_ids = new.provider_restriction_provider_ids,
    provider_restriction_enforce_allowed = new.provider_restriction_enforce_allowed,
    model_restriction_mode = new.model_restriction_mode,
    allowed_api_model_ids = new.model_restriction_model_ids,
    updated_at = now()
  where g.workspace_id = new.workspace_id
    and g.is_workspace_baseline
    and (
      g.privacy_enable_paid_may_train, g.privacy_enable_free_may_train, g.privacy_enable_free_may_publish_prompts,
      g.privacy_enable_input_output_logging, g.privacy_zdr_only,
      g.privacy_enable_safety_retention, g.privacy_zdr_allow_safety_retention,
      g.provider_restriction_mode, g.provider_restriction_provider_ids, g.provider_restriction_enforce_allowed,
      g.model_restriction_mode, g.allowed_api_model_ids
    ) is distinct from (
      new.privacy_enable_paid_may_train, new.privacy_enable_free_may_train, new.privacy_enable_free_may_publish_prompts,
      new.privacy_enable_input_output_logging, new.privacy_zdr_only,
      new.privacy_enable_safety_retention, new.privacy_zdr_allow_safety_retention,
      new.provider_restriction_mode, new.provider_restriction_provider_ids, new.provider_restriction_enforce_allowed,
      new.model_restriction_mode, new.model_restriction_model_ids
    );

  if not found
    and not (
      new.privacy_enable_paid_may_train and new.privacy_enable_free_may_train
      and new.privacy_enable_free_may_publish_prompts and new.privacy_enable_input_output_logging
      and not new.privacy_zdr_only
      and new.privacy_enable_safety_retention and not new.privacy_zdr_allow_safety_retention
      and new.provider_restriction_mode = 'none' and not new.provider_restriction_enforce_allowed
      and new.model_restriction_mode = 'none')
    and not exists (
      select 1 from public.workspace_guardrails g
      where g.workspace_id = new.workspace_id and g.is_workspace_baseline)
  then
    perform private.ensure_workspace_baseline_guardrail(new.workspace_id);
  end if;
  return null;
end;
$function$;

COMMENT ON FUNCTION "private"."sync_workspace_baseline_guardrail"() IS 'Keeps the workspace baseline guardrail and the workspace_settings privacy and restriction columns equal in both directions, creating the baseline when older code saves restricting values for a workspace without one.';

REVOKE ALL ON FUNCTION "private"."sync_workspace_baseline_guardrail"() FROM PUBLIC;

REVOKE ALL ON FUNCTION "private"."sync_workspace_baseline_guardrail"() FROM "postgres";

GRANT EXECUTE ON FUNCTION "private"."sync_workspace_baseline_guardrail"() TO "postgres";

-- The workspace_settings trigger fires only for the listed columns, so it is recreated with the new two.
DROP TRIGGER IF EXISTS sync_workspace_baseline_guardrail ON public.workspace_settings;
CREATE TRIGGER sync_workspace_baseline_guardrail
  AFTER INSERT OR UPDATE OF privacy_enable_paid_may_train, privacy_enable_free_may_train, privacy_enable_free_may_publish_prompts, privacy_enable_input_output_logging, privacy_zdr_only, privacy_enable_safety_retention, privacy_zdr_allow_safety_retention, provider_restriction_mode, provider_restriction_provider_ids, provider_restriction_enforce_allowed, model_restriction_mode, model_restriction_model_ids ON public.workspace_settings
  FOR EACH ROW
  EXECUTE FUNCTION private.sync_workspace_baseline_guardrail();

CREATE OR REPLACE FUNCTION public.save_workspace_baseline_guardrail (
  p_workspace_id uuid,
  p_settings     jsonb
)
  RETURNS jsonb
  LANGUAGE plpgsql
  SECURITY DEFINER
  SET search_path TO ''
  AS $function$
-- Saves the workspace-wide rules (Settings, Privacy and PATCH /v1/control/settings) to the
-- workspace's baseline guardrail in one transaction, creating the baseline and its workspace
-- assignment first when the workspace has none. p_settings holds only the columns to change, named as
-- on workspace_guardrails (allowed_api_model_ids, not model_restriction_model_ids); a key that is
-- missing or null keeps its value. private.sync_workspace_baseline_guardrail copies the result to the
-- workspace_settings columns. Returns the saved baseline row.
declare
  v_id uuid;
  v_unknown text;
  v_row public.workspace_guardrails;
begin
  if p_workspace_id is null or p_settings is null or jsonb_typeof(p_settings) <> 'object' then
    raise exception 'invalid_workspace_baseline_settings' using errcode = '22023';
  end if;

  select key into v_unknown
  from jsonb_object_keys(p_settings) as key
  where key not in (
    'privacy_enable_paid_may_train', 'privacy_enable_free_may_train', 'privacy_enable_free_may_publish_prompts',
    'privacy_enable_input_output_logging', 'privacy_zdr_only',
    'privacy_enable_safety_retention', 'privacy_zdr_allow_safety_retention',
    'provider_restriction_mode', 'provider_restriction_provider_ids', 'provider_restriction_enforce_allowed',
    'model_restriction_mode', 'allowed_api_model_ids')
  limit 1;
  if v_unknown is not null then
    raise exception 'invalid_workspace_baseline_settings'
      using errcode = '22023', detail = format('%s is not a workspace baseline setting.', v_unknown);
  end if;

  v_id := private.ensure_workspace_baseline_guardrail(p_workspace_id);

  update public.workspace_guardrails g set
    privacy_enable_paid_may_train = coalesce((p_settings ->> 'privacy_enable_paid_may_train')::boolean, g.privacy_enable_paid_may_train),
    privacy_enable_free_may_train = coalesce((p_settings ->> 'privacy_enable_free_may_train')::boolean, g.privacy_enable_free_may_train),
    privacy_enable_free_may_publish_prompts = coalesce((p_settings ->> 'privacy_enable_free_may_publish_prompts')::boolean, g.privacy_enable_free_may_publish_prompts),
    privacy_enable_input_output_logging = coalesce((p_settings ->> 'privacy_enable_input_output_logging')::boolean, g.privacy_enable_input_output_logging),
    privacy_zdr_only = coalesce((p_settings ->> 'privacy_zdr_only')::boolean, g.privacy_zdr_only),
    privacy_enable_safety_retention = coalesce((p_settings ->> 'privacy_enable_safety_retention')::boolean, g.privacy_enable_safety_retention),
    privacy_zdr_allow_safety_retention = coalesce((p_settings ->> 'privacy_zdr_allow_safety_retention')::boolean, g.privacy_zdr_allow_safety_retention),
    provider_restriction_mode = coalesce(p_settings ->> 'provider_restriction_mode', g.provider_restriction_mode),
    provider_restriction_provider_ids = case
      when jsonb_typeof(p_settings -> 'provider_restriction_provider_ids') = 'array'
        then array(select jsonb_array_elements_text(p_settings -> 'provider_restriction_provider_ids'))
      else g.provider_restriction_provider_ids
    end,
    provider_restriction_enforce_allowed = coalesce((p_settings ->> 'provider_restriction_enforce_allowed')::boolean, g.provider_restriction_enforce_allowed),
    model_restriction_mode = coalesce(p_settings ->> 'model_restriction_mode', g.model_restriction_mode),
    allowed_api_model_ids = case
      when jsonb_typeof(p_settings -> 'allowed_api_model_ids') = 'array'
        then array(select jsonb_array_elements_text(p_settings -> 'allowed_api_model_ids'))
      else g.allowed_api_model_ids
    end,
    updated_at = now()
  where g.id = v_id
  returning * into v_row;

  return to_jsonb(v_row);
end;
$function$;

COMMENT ON FUNCTION "public"."save_workspace_baseline_guardrail"(uuid, jsonb) IS 'Saves the workspace-wide privacy and restriction rules to the workspace baseline guardrail, creating it (and its workspace assignment) if missing, in one transaction. Mirrored to workspace_settings by a trigger. Service role only.';

GRANT EXECUTE ON FUNCTION "public"."save_workspace_baseline_guardrail"(uuid, jsonb) TO "service_role";

REVOKE ALL ON FUNCTION "public"."save_workspace_baseline_guardrail"(uuid, jsonb) FROM "postgres";

GRANT EXECUTE ON FUNCTION "public"."save_workspace_baseline_guardrail"(uuid, jsonb) TO "postgres";

REVOKE ALL ON FUNCTION "public"."save_workspace_baseline_guardrail"(uuid, jsonb) FROM PUBLIC, "anon", "authenticated";
