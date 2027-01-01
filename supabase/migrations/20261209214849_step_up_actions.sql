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

-- Approving a join request adds a member: it asks for "Confirm it's you" like the other members changes,
-- in the function too, since a signed-in person can call it directly.
CREATE OR REPLACE FUNCTION public.step_up_session_confirmed ()
  RETURNS boolean
  LANGUAGE sql
  STABLE
  SECURITY DEFINER
  SET search_path TO ''
  AS $function$
  -- Has the calling session confirmed it's them in the last 10 minutes? For checks inside
  -- functions a signed-in person can call directly; the same rule as the web API's
  -- stepUpConfirmed. Accounts whose authenticators are all at least a day old confirm with one
  -- (a code in the session token's sign-in methods); others, including any that added one in the
  -- last day, with an emailed code's grant for this session.
  with app as (
    select exists (
        select 1 from auth.mfa_factors f
        where f.user_id = auth.uid() and f.factor_type = 'totp' and f.status = 'verified'
      ) and not exists (
        select 1 from auth.mfa_factors f
        where f.user_id = auth.uid() and f.factor_type = 'totp' and f.status = 'verified'
          and f.created_at > now() - interval '24 hours'
      ) as confirms
  )
  select case when (select confirms from app) then
    coalesce((
      select max((e.value->>'timestamp')::bigint)
        from jsonb_array_elements(
          case when jsonb_typeof(auth.jwt()->'amr') = 'array' then auth.jwt()->'amr' else '[]'::jsonb end
        ) e
        where e.value->>'method' = 'totp'
    ) between extract(epoch from now())::bigint - 600 and extract(epoch from now())::bigint + 60, false)
  else
    exists (
      select 1 from private.step_up_grants g
      where g.user_id = auth.uid()
        and g.session_id = nullif(auth.jwt()->>'session_id', '')::uuid
        and g.purpose = 'action'
        and g.expires_at > now()
    )
  end;
$function$;

REVOKE ALL ON FUNCTION "public"."step_up_session_confirmed"() FROM PUBLIC, "anon", "authenticated";

REVOKE ALL ON FUNCTION "public"."step_up_session_confirmed"() FROM "postgres";

GRANT EXECUTE ON FUNCTION "public"."step_up_session_confirmed"() TO "postgres";

GRANT EXECUTE ON FUNCTION "public"."step_up_session_confirmed"() TO "service_role";

CREATE OR REPLACE FUNCTION public.approve_workspace_join_request (
  p_request_id uuid
)
  RETURNS TABLE (
    id                uuid,
    workspace_id      uuid,
    requester_user_id uuid,
    invite_id         uuid
  )
  LANGUAGE plpgsql
  SECURITY DEFINER
  SET search_path TO ''
  AS $function$
declare
  v_user_id uuid := auth.uid();
  v_req public.workspace_join_requests%rowtype;
  v_role public.workspace_role := 'member'::public.workspace_role;
begin
  if not public.mfa_satisfied() then
    raise exception using errcode = '42501', message = 'mfa_required';
  end if;

  -- A token issued to an OAuth client (the CLI and desktop app too) cannot change membership.
  if public.request_is_oauth_client() then
    raise exception using errcode = '42501', message = 'oauth_client_refused';
  end if;

  if v_user_id is null then
    raise exception using errcode = '42501', message = 'Unauthorized';
  end if;

  select *
    into v_req
  from public.workspace_join_requests
  where workspace_join_requests.id = p_request_id
    and public.is_workspace_admin(workspace_join_requests.workspace_id)
  for update;

  if not found then
    raise exception using errcode = '42501', message = 'Join request not found or not authorized';
  end if;

  -- Adding someone is a members change: "Confirm it's you" first when settings ask for it.
  if public.step_up_required(v_user_id, v_req.workspace_id, 'members') and not public.step_up_session_confirmed() then
    raise exception using errcode = '42501', message = 'step_up_required';
  end if;

  if v_req.status <> 'pending'::public.join_request_status then
    raise exception using errcode = '23514', message = 'Request already decided';
  end if;

  if not public.is_workspace_admin(v_req.workspace_id) then
    raise exception using errcode = '42501', message = 'Only owners or admins may approve join requests.';
  end if;

  if v_req.invite_id is not null then
    update public.workspace_invites ti
      set uses_count = coalesce(ti.uses_count, 0) + 1
    where ti.id = v_req.invite_id
      and ti.workspace_id = v_req.workspace_id
      and (ti.expires_at is null or ti.expires_at > now())
      and (ti.max_uses is null or coalesce(ti.uses_count, 0) < ti.max_uses)
    returning ti.role into v_role;

    if not found then
      raise exception using errcode = '23514', message = 'Invite is invalid for this request';
    end if;
  end if;

  -- Making someone an admin is the owner's call, also when the role comes from the invite.
  if v_role = 'admin'::public.workspace_role and not exists (
    select 1 from public.workspaces w where w.id = v_req.workspace_id and w.owner_user_id = v_user_id
  ) then
    raise exception using errcode = '42501', message = 'workspace_admin_owner_only',
      detail = 'Only the workspace owner can approve someone as an admin.';
  end if;

  insert into public.workspace_members (workspace_id, user_id, role)
  values (v_req.workspace_id, v_req.requester_user_id, v_role)
  on conflict on constraint workspace_members_pkey do nothing;

  return query
  update public.workspace_join_requests r
     set status = 'approved'::public.join_request_status,
         decided_by = v_user_id,
         decided_at = now()
   where r.id = v_req.id
     and r.status = 'pending'::public.join_request_status
  returning r.id, r.workspace_id, r.requester_user_id, r.invite_id;

  if not found then
    raise exception using errcode = '23514', message = 'Request already decided';
  end if;
end;
$function$;

GRANT EXECUTE ON FUNCTION "public"."approve_workspace_join_request"(uuid) TO "authenticated";

GRANT EXECUTE ON FUNCTION "public"."approve_workspace_join_request"(uuid) TO "service_role";

REVOKE ALL ON FUNCTION "public"."approve_workspace_join_request"(uuid) FROM "postgres";

GRANT EXECUTE ON FUNCTION "public"."approve_workspace_join_request"(uuid) TO "postgres";

REVOKE ALL ON FUNCTION "public"."approve_workspace_join_request"(uuid) FROM PUBLIC, "anon";

-- An email when an authenticator app is added: a new one can't confirm for its first day, and this
-- tells the owner in time to remove one they didn't add.
CREATE OR REPLACE FUNCTION private.enqueue_authenticator_added_email ()
  RETURNS trigger
  LANGUAGE plpgsql
  SECURITY DEFINER
  SET search_path TO ''
  AS $function$
begin
  -- Emails the person when an authenticator app is verified on their account (once per factor).
  -- A new one can't confirm "Confirm it's you" for its first day; this email is their chance to
  -- notice one they didn't add. Never blocks the sign-in change itself.
  if new.factor_type::text <> 'totp' or new.status::text <> 'verified' then
    return new;
  end if;
  if tg_op = 'UPDATE' and old.status::text = 'verified' then
    return new;
  end if;
  begin
    insert into public.email_outbox (kind, template, to_email, user_id, payload, dedupe_key)
    select 'security_authenticator_added', 'security_authenticator_added', u.email, u.id,
      jsonb_build_object('factor_name', nullif(trim(coalesce(new.friendly_name, '')), ''), 'added_at', now()),
      'authenticator_added:' || new.id::text
    from auth.users u
    where u.id = new.user_id and nullif(trim(u.email), '') is not null
    on conflict (dedupe_key) do nothing;
  exception when others then
    raise warning '[authenticator-added-email] not queued: %', sqlerrm;
  end;
  return new;
end;
$function$;

REVOKE ALL ON FUNCTION "private"."enqueue_authenticator_added_email"() FROM PUBLIC, "anon", "authenticated";

REVOKE ALL ON FUNCTION "private"."enqueue_authenticator_added_email"() FROM "postgres";

GRANT EXECUTE ON FUNCTION "private"."enqueue_authenticator_added_email"() TO "postgres";

GRANT EXECUTE ON FUNCTION "private"."enqueue_authenticator_added_email"() TO "service_role";

CREATE TRIGGER on_auth_mfa_factor_verified_email
  AFTER INSERT OR UPDATE OF status ON auth.mfa_factors
  FOR EACH ROW
  EXECUTE FUNCTION private.enqueue_authenticator_added_email();
