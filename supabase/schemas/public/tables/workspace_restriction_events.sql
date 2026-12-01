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
