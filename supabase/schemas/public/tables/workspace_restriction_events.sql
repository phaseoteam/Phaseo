CREATE TABLE "public"."workspace_restriction_events" (
  "id"            uuid                     NOT NULL DEFAULT gen_random_uuid(),
  "workspace_id"  uuid                     NOT NULL,
  "action"        text                     NOT NULL,
  "source"        text                     NOT NULL,
  "reason"        text                     NOT NULL,
  "actor_user_id" uuid,
  "created_at"    timestamp with time zone NOT NULL DEFAULT now(),
  CONSTRAINT "workspace_restriction_events_action_check" CHECK ((action = ANY (ARRAY['restricted'::text, 'unrestricted'::text]))),
  CONSTRAINT "workspace_restriction_events_pkey" PRIMARY KEY (id),
  CONSTRAINT "workspace_restriction_events_reason_length" CHECK (((char_length(reason) >= 1) AND (char_length(reason) <= 500))),
  CONSTRAINT "workspace_restriction_events_source_check" CHECK ((source = ANY (ARRAY['admin'::text, 'automatic'::text])))
);

ALTER TABLE "public"."workspace_restriction_events"
  ENABLE ROW LEVEL SECURITY;

CREATE INDEX workspace_restriction_events_workspace_created_idx ON public.workspace_restriction_events USING btree (workspace_id, created_at DESC);

CREATE POLICY "deny_direct_client_access" ON "public"."workspace_restriction_events"
  AS RESTRICTIVE
  FOR ALL
  TO "anon", "authenticated"
  USING (false)
  WITH CHECK (false);

COMMENT ON TABLE "public"."workspace_restriction_events" IS 'Append-only, staff-only history of workspace restrictions: who restricted or unrestricted a workspace and why. Never shown to workspace members.';

REVOKE ALL ON TABLE "public"."workspace_restriction_events" FROM "anon", "authenticated", "service_role";

GRANT INSERT, SELECT ON TABLE "public"."workspace_restriction_events" TO "service_role";
