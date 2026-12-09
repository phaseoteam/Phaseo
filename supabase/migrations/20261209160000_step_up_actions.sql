-- "Confirm it's you" before sensitive actions, chosen in Security settings.
-- Each person picks the actions they want to confirm (every purchase, API keys, provider keys,
-- payment methods, deletions, members); a workspace owner can require any of them for every
-- member. A confirmed email code now grants either a purchase or these actions (purpose
-- 'action'). Auto Top-Up can no longer be turned on without two-factor sign-in: the "I accept
-- the risk" bypass is gone (no workspace used it) and existing settings are left as they are.
-- Everything here is service-role only.

ALTER TABLE "private"."step_up_challenges" DROP CONSTRAINT "step_up_challenges_purpose_check";

ALTER TABLE "private"."step_up_challenges" ADD CONSTRAINT "step_up_challenges_purpose_check" CHECK ((purpose = ANY (ARRAY['purchase'::text, 'action'::text])));

ALTER TABLE "private"."step_up_grants" DROP CONSTRAINT "step_up_grants_purpose_check";

ALTER TABLE "private"."step_up_grants" ADD CONSTRAINT "step_up_grants_purpose_check" CHECK ((purpose = ANY (ARRAY['purchase'::text, 'action'::text])));

COMMENT ON TABLE "private"."step_up_grants" IS 'A confirmed "Confirm it''s you" email code: lets that session go on for 10 minutes: purpose ''action'' covers the sensitive actions in settings, ''purchase'' a purchase (with assessment_id, that one purchase). Authenticator-app confirmations need no row: they are read from the session token''s own sign-in methods.';

CREATE TABLE "private"."step_up_preferences" (
  "user_id"     uuid                     NOT NULL,
  "actions"     text[]                   NOT NULL DEFAULT '{}'::text[],
  "updated_at"  timestamp with time zone NOT NULL DEFAULT now(),
  CONSTRAINT "step_up_preferences_pkey" PRIMARY KEY (user_id),
  CONSTRAINT "step_up_preferences_user_id_fkey" FOREIGN KEY (user_id) REFERENCES auth.users(id) ON DELETE CASCADE,
  CONSTRAINT "step_up_preferences_actions_check" CHECK ((actions <@ ARRAY['purchases'::text, 'api_keys'::text, 'provider_keys'::text, 'payment_methods'::text, 'deletions'::text, 'members'::text]))
);

ALTER TABLE "private"."step_up_preferences"
  ENABLE ROW LEVEL SECURITY;

COMMENT ON TABLE "private"."step_up_preferences" IS 'The actions a person asked to "Confirm it''s you" before (Security settings). ''purchases'' means every purchase, not only the ones the risk score flags; the others are off unless listed.';

CREATE TABLE "private"."workspace_step_up_policies" (
  "workspace_id"  uuid                     NOT NULL,
  "actions"       text[]                   NOT NULL DEFAULT '{}'::text[],
  "updated_by"    uuid,
  "updated_at"    timestamp with time zone NOT NULL DEFAULT now(),
  CONSTRAINT "workspace_step_up_policies_pkey" PRIMARY KEY (workspace_id),
  CONSTRAINT "workspace_step_up_policies_workspace_id_fkey" FOREIGN KEY (workspace_id) REFERENCES public.workspaces(id) ON DELETE CASCADE,
  CONSTRAINT "workspace_step_up_policies_updated_by_fkey" FOREIGN KEY (updated_by) REFERENCES auth.users(id) ON DELETE SET NULL,
  CONSTRAINT "workspace_step_up_policies_actions_check" CHECK ((actions <@ ARRAY['purchases'::text, 'api_keys'::text, 'provider_keys'::text, 'payment_methods'::text, 'deletions'::text, 'members'::text]))
);

ALTER TABLE "private"."workspace_step_up_policies"
  ENABLE ROW LEVEL SECURITY;

COMMENT ON TABLE "private"."workspace_step_up_policies" IS 'The actions a workspace owner requires every member to "Confirm it''s you" before, on top of each person''s own choices.';

CREATE OR REPLACE FUNCTION public.step_up_settings_get (
  p_user_id uuid,
  p_workspace_id uuid
)
  RETURNS jsonb
  LANGUAGE sql
  STABLE
  SECURITY DEFINER
  SET search_path TO ''
  AS $function$
  -- The person's own "Confirm it's you" choices and the workspace's policy (service role).
  select jsonb_build_object(
    'personal', coalesce((select to_jsonb(p.actions) from private.step_up_preferences p where p.user_id = p_user_id), '[]'::jsonb),
    'workspace', coalesce((select to_jsonb(w.actions) from private.workspace_step_up_policies w where w.workspace_id = p_workspace_id), '[]'::jsonb),
    'is_owner', exists (
      select 1 from public.workspaces ws where ws.id = p_workspace_id and ws.owner_user_id = p_user_id
    ) or exists (
      select 1 from public.workspace_members m
      where m.workspace_id = p_workspace_id and m.user_id = p_user_id and m.role::text = 'owner'
    )
  );
$function$;

REVOKE ALL ON FUNCTION "public"."step_up_settings_get"(uuid, uuid) FROM PUBLIC, "anon", "authenticated";

REVOKE ALL ON FUNCTION "public"."step_up_settings_get"(uuid, uuid) FROM "postgres";

GRANT EXECUTE ON FUNCTION "public"."step_up_settings_get"(uuid, uuid) TO "postgres";

GRANT EXECUTE ON FUNCTION "public"."step_up_settings_get"(uuid, uuid) TO "service_role";

CREATE OR REPLACE FUNCTION public.step_up_settings_set (
  p_user_id uuid,
  p_actions text[]
)
  RETURNS text[]
  LANGUAGE plpgsql
  SECURITY DEFINER
  SET search_path TO ''
  AS $function$
declare
  v_actions text[];
begin
  -- Saves the actions a person wants to "Confirm it's you" before (service role).
  select coalesce(array_agg(distinct a order by a), '{}') into v_actions from unnest(coalesce(p_actions, '{}')) as a;
  insert into private.step_up_preferences (user_id, actions, updated_at)
  values (p_user_id, v_actions, now())
  on conflict (user_id) do update set actions = excluded.actions, updated_at = excluded.updated_at;
  return v_actions;
end;
$function$;

REVOKE ALL ON FUNCTION "public"."step_up_settings_set"(uuid, text[]) FROM PUBLIC, "anon", "authenticated";

REVOKE ALL ON FUNCTION "public"."step_up_settings_set"(uuid, text[]) FROM "postgres";

GRANT EXECUTE ON FUNCTION "public"."step_up_settings_set"(uuid, text[]) TO "postgres";

GRANT EXECUTE ON FUNCTION "public"."step_up_settings_set"(uuid, text[]) TO "service_role";

CREATE OR REPLACE FUNCTION public.step_up_policy_set (
  p_user_id uuid,
  p_workspace_id uuid,
  p_actions text[]
)
  RETURNS text[]
  LANGUAGE plpgsql
  SECURITY DEFINER
  SET search_path TO ''
  AS $function$
declare
  v_actions text[];
begin
  -- Saves the actions every member of the workspace must "Confirm it's you" before (service role).
  -- Only the workspace's owner can.
  if not (
    exists (select 1 from public.workspaces ws where ws.id = p_workspace_id and ws.owner_user_id = p_user_id)
    or exists (
      select 1 from public.workspace_members m
      where m.workspace_id = p_workspace_id and m.user_id = p_user_id and m.role::text = 'owner'
    )
  ) then
    raise exception 'not_owner';
  end if;
  select coalesce(array_agg(distinct a order by a), '{}') into v_actions from unnest(coalesce(p_actions, '{}')) as a;
  insert into private.workspace_step_up_policies (workspace_id, actions, updated_by, updated_at)
  values (p_workspace_id, v_actions, p_user_id, now())
  on conflict (workspace_id) do update
    set actions = excluded.actions, updated_by = excluded.updated_by, updated_at = excluded.updated_at;
  return v_actions;
end;
$function$;

REVOKE ALL ON FUNCTION "public"."step_up_policy_set"(uuid, uuid, text[]) FROM PUBLIC, "anon", "authenticated";

REVOKE ALL ON FUNCTION "public"."step_up_policy_set"(uuid, uuid, text[]) FROM "postgres";

GRANT EXECUTE ON FUNCTION "public"."step_up_policy_set"(uuid, uuid, text[]) TO "postgres";

GRANT EXECUTE ON FUNCTION "public"."step_up_policy_set"(uuid, uuid, text[]) TO "service_role";

CREATE OR REPLACE FUNCTION public.step_up_required (
  p_user_id uuid,
  p_workspace_id uuid,
  p_action text
)
  RETURNS boolean
  LANGUAGE sql
  STABLE
  SECURITY DEFINER
  SET search_path TO ''
  AS $function$
  -- Must this person "Confirm it's you" before this action, by their own choice or the
  -- workspace's policy? (service role) For 'purchases', true means every purchase.
  select exists (
    select 1 from private.step_up_preferences p where p.user_id = p_user_id and p_action = any (p.actions)
  ) or exists (
    select 1 from private.workspace_step_up_policies w where w.workspace_id = p_workspace_id and p_action = any (w.actions)
  );
$function$;

REVOKE ALL ON FUNCTION "public"."step_up_required"(uuid, uuid, text) FROM PUBLIC, "anon", "authenticated";

REVOKE ALL ON FUNCTION "public"."step_up_required"(uuid, uuid, text) FROM "postgres";

GRANT EXECUTE ON FUNCTION "public"."step_up_required"(uuid, uuid, text) TO "postgres";

GRANT EXECUTE ON FUNCTION "public"."step_up_required"(uuid, uuid, text) TO "service_role";

CREATE OR REPLACE FUNCTION public.update_workspace_auto_top_up (
  p_workspace_id            uuid,
  p_enabled                 boolean,
  p_balance_threshold_nanos bigint,
  p_amount_nanos            bigint,
  p_payment_method_id       text,
  p_mfa_enabled             boolean,
  p_mfa_bypass_acknowledged boolean,
  p_mfa_bypass_phrase       text,
  p_actor_user_id           uuid    DEFAULT NULL::uuid,
  p_request_id              text    DEFAULT NULL::text
)
  RETURNS SETOF public.wallets
  LANGUAGE plpgsql
  SECURITY DEFINER
  SET search_path TO 'public'
  AS $function$
declare
  v_wallet public.wallets%rowtype;
begin
  if p_workspace_id is null then
    raise exception 'missing_workspace_id';
  end if;

  select *
  into v_wallet
  from public.wallets
  where workspace_id = p_workspace_id
  for update;

  if not found then
    raise exception 'wallet_not_found';
  end if;

  -- Turning Auto Top-Up on, or changing it while on, needs two-factor sign-in: it charges the card
  -- with no one there to confirm. The bypass arguments are kept for older callers and ignored.
  if p_enabled and not coalesce(p_mfa_enabled, false) then
    raise exception 'mfa_required';
  end if;

  update public.wallets
  set auto_top_up_enabled = p_enabled,
      low_balance_threshold = case when p_enabled then coalesce(p_balance_threshold_nanos, 0) else 0 end,
      auto_top_up_amount = case when p_enabled then coalesce(p_amount_nanos, 0) else 0 end,
      auto_top_up_account_id = case when p_enabled then p_payment_method_id else null end,
      updated_at = now()
  where workspace_id = p_workspace_id;

  return query
  select updated_wallet.*
  from public.wallets as updated_wallet
  where updated_wallet.workspace_id = p_workspace_id;
end;
$function$;

GRANT EXECUTE ON FUNCTION "public"."update_workspace_auto_top_up"(uuid, boolean, bigint, bigint, text, boolean, boolean, text, uuid, text) TO "service_role";

REVOKE ALL ON FUNCTION "public"."update_workspace_auto_top_up"(uuid, boolean, bigint, bigint, text, boolean, boolean, text, uuid, text) FROM "postgres";

GRANT EXECUTE ON FUNCTION "public"."update_workspace_auto_top_up"(uuid, boolean, bigint, bigint, text, boolean, boolean, text, uuid, text) TO "postgres";

REVOKE ALL ON FUNCTION "public"."update_workspace_auto_top_up"(uuid, boolean, bigint, bigint, text, boolean, boolean, text, uuid, text) FROM PUBLIC, "anon", "authenticated";
