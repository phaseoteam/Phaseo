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
