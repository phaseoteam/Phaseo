-- Anthropic user profiles: one uprof_ per workspace, sent as anthropic-user-profile-id on Claude API
-- requests the gateway makes with its own key, so an Anthropic restriction or ban applies to that
-- workspace instead of the whole organization. Service role only; nothing reads it until the
-- gateway's ANTHROPIC_USER_PROFILES_ENABLED flag is on.

CREATE TABLE "public"."workspace_anthropic_user_profiles" (
  "workspace_id"           uuid                     NOT NULL,
  "profile_id"             text,
  "status"                 text                     NOT NULL DEFAULT 'pending'::text,
  "attempts"               integer                  NOT NULL DEFAULT 0,
  "claimed_at"             timestamp with time zone,
  "last_error"             text,
  "enforcement_status"     text                     NOT NULL DEFAULT 'unrestricted'::text,
  "enforcement_actions"    jsonb                    NOT NULL DEFAULT '[]'::jsonb,
  "enforcement_checked_at" timestamp with time zone,
  "created_at"             timestamp with time zone NOT NULL DEFAULT now(),
  "updated_at"             timestamp with time zone NOT NULL DEFAULT now(),
  CONSTRAINT "workspace_anthropic_user_profiles_actions_check" CHECK ((jsonb_typeof(enforcement_actions) = 'array'::text)),
  CONSTRAINT "workspace_anthropic_user_profiles_attempts_check" CHECK ((attempts >= 0)),
  CONSTRAINT "workspace_anthropic_user_profiles_pkey" PRIMARY KEY (workspace_id),
  CONSTRAINT "workspace_anthropic_user_profiles_profile_id_check" CHECK (((profile_id IS NULL) OR (profile_id ~ '^uprof_[A-Za-z0-9]{1,128}$'::text))),
  CONSTRAINT "workspace_anthropic_user_profiles_profile_id_key" UNIQUE (profile_id),
  CONSTRAINT "workspace_anthropic_user_profiles_status_check" CHECK (((status = ANY (ARRAY['pending'::text, 'active'::text, 'failed'::text])) AND ((status = 'active'::text) = (profile_id IS NOT NULL)))),
  CONSTRAINT "workspace_anthropic_user_profiles_workspace_id_fkey" FOREIGN KEY (workspace_id) REFERENCES public.workspaces(id) ON DELETE CASCADE
);

ALTER TABLE "public"."workspace_anthropic_user_profiles"
  ENABLE ROW LEVEL SECURITY;

CREATE INDEX workspace_anthropic_user_profiles_enforced_idx ON public.workspace_anthropic_user_profiles USING btree (enforcement_status)
  WHERE (enforcement_status <> 'unrestricted'::text);

CREATE TRIGGER workspace_anthropic_user_profiles_set_updated_at
  BEFORE UPDATE ON public.workspace_anthropic_user_profiles
  FOR EACH ROW
  EXECUTE FUNCTION public.set_updated_at_if_changed();

COMMENT ON TABLE "public"."workspace_anthropic_user_profiles" IS 'The Anthropic user profile (uprof_) the gateway sends as anthropic-user-profile-id on Claude API requests it makes with its own key for this workspace, so an Anthropic restriction or ban applies to the workspace instead of the whole Phaseo organization. Created on the workspace''s first such request. Service role only.';

COMMENT ON COLUMN "public"."workspace_anthropic_user_profiles"."status" IS 'pending while a gateway instance holds the claim to create the profile (claimed_at), active once profile_id is stored, failed after a create attempt failed (retried once the claim is stale).';

COMMENT ON COLUMN "public"."workspace_anthropic_user_profiles"."enforcement_status" IS 'Anthropic''s enforcement_status for the profile (unrestricted, pending, restricted or banned, or a newer value), copied by the scheduled sync. Anthropic sends no webhooks for changes.';

COMMENT ON COLUMN "public"."workspace_anthropic_user_profiles"."enforcement_actions" IS 'Anthropic''s open enforcement_actions for the profile at enforcement_checked_at. Actions drop off once they end, so this is not a history.';

REVOKE ALL ON TABLE "public"."workspace_anthropic_user_profiles" FROM "service_role";

GRANT DELETE, INSERT, SELECT, UPDATE ON TABLE "public"."workspace_anthropic_user_profiles" TO "service_role";

REVOKE ALL ON TABLE "public"."workspace_anthropic_user_profiles" FROM "anon", "authenticated";

CREATE OR REPLACE FUNCTION public.claim_anthropic_user_profile_provisioning (
  p_workspace_id uuid,
  p_stale_after  interval DEFAULT '00:10:00'::interval,
  p_max_attempts integer  DEFAULT 5
)
  RETURNS boolean
  LANGUAGE plpgsql
  SECURITY DEFINER
  SET search_path TO ''
  AS $function$
-- Claims the right to create this workspace's Anthropic user profile. Creating one is not idempotent
-- on Anthropic's side, so only the caller that gets true may call POST /v1/user_profiles. A claim
-- that has not produced a profile within p_stale_after (crashed isolate, failed call) can be taken
-- again, up to p_max_attempts in total.
declare
  v_claimed boolean;
begin
  insert into public.workspace_anthropic_user_profiles as p (workspace_id, status, attempts, claimed_at)
  values (p_workspace_id, 'pending', 1, now())
  on conflict (workspace_id) do update
    set status = 'pending', attempts = p.attempts + 1, claimed_at = now()
    where p.profile_id is null
      and p.attempts < p_max_attempts
      and (p.claimed_at is null or p.claimed_at < now() - p_stale_after)
  returning true into v_claimed;
  return coalesce(v_claimed, false);
end;
$function$;

COMMENT ON FUNCTION "public"."claim_anthropic_user_profile_provisioning"(uuid, interval, integer) IS 'Returns true when the caller may create the workspace''s Anthropic user profile: no profile is stored, no fresh claim is held and attempts remain. Service role only.';

REVOKE ALL ON FUNCTION "public"."claim_anthropic_user_profile_provisioning"(uuid, interval, integer) FROM PUBLIC;

REVOKE ALL ON FUNCTION "public"."claim_anthropic_user_profile_provisioning"(uuid, interval, integer) FROM "postgres";

GRANT EXECUTE ON FUNCTION "public"."claim_anthropic_user_profile_provisioning"(uuid, interval, integer) TO "postgres";

GRANT EXECUTE ON FUNCTION "public"."claim_anthropic_user_profile_provisioning"(uuid, interval, integer) TO "service_role";

REVOKE ALL ON FUNCTION "public"."claim_anthropic_user_profile_provisioning"(uuid, interval, integer) FROM "anon", "authenticated";
