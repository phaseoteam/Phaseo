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
