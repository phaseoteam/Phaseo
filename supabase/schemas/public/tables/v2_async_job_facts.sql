CREATE TABLE "public"."v2_async_job_facts" (
  "id"                    uuid                     NOT NULL DEFAULT gen_random_uuid(),
  "workspace_id"          uuid                     NOT NULL,
  "kind"                  text                     NOT NULL,
  "internal_id"           text                     NOT NULL,
  "provider_slug"         text                     NOT NULL,
  "model_slug"            text,
  "api_model_id"          text,
  "async_tier"            text                     NOT NULL,
  "completion_window"     text,
  "outcome"               text                     NOT NULL,
  "request_count"         integer,
  "submitted_at"          timestamp with time zone NOT NULL,
  "upstream_started_at"   timestamp with time zone,
  "upstream_completed_at" timestamp with time zone,
  "observed_completed_at" timestamp with time zone NOT NULL,
  "turnaround_ms"         bigint,
  "timing_source"         text,
  "window_ms"             bigint,
  "within_window"         boolean,
  "created_at"            timestamp with time zone NOT NULL DEFAULT now(),
  CONSTRAINT "v2_async_job_facts_pkey" PRIMARY KEY (id),
  CONSTRAINT "v2_async_job_facts_job_key" UNIQUE (workspace_id, kind, internal_id),
  CONSTRAINT "v2_async_job_facts_async_tier_check" CHECK ((async_tier = ANY (ARRAY['background_soonest'::text, 'background_2h'::text, 'background_8h'::text, 'batch'::text]))),
  CONSTRAINT "v2_async_job_facts_kind_check" CHECK ((kind = ANY (ARRAY['response'::text, 'batch'::text]))),
  CONSTRAINT "v2_async_job_facts_outcome_check" CHECK ((outcome = ANY (ARRAY['completed'::text, 'failed'::text, 'expired'::text, 'cancelled'::text, 'incomplete'::text]))),
  CONSTRAINT "v2_async_job_facts_timing_source_check" CHECK ((timing_source = ANY (ARRAY['upstream'::text, 'observed'::text]))),
  CONSTRAINT "v2_async_job_facts_workspace_id_fkey" FOREIGN KEY (workspace_id) REFERENCES public.workspaces(id) ON DELETE CASCADE
);

ALTER TABLE "public"."v2_async_job_facts"
  ENABLE ROW LEVEL SECURITY;

CREATE INDEX v2_async_job_facts_model_tier_idx ON public.v2_async_job_facts USING btree (model_slug, async_tier, observed_completed_at DESC);

CREATE POLICY "service_role_full_access" ON "public"."v2_async_job_facts"
  FOR ALL
  TO "service_role"
  USING (true)
  WITH CHECK (true);

GRANT DELETE, INSERT, MAINTAIN, REFERENCES, SELECT, TRIGGER, TRUNCATE, UPDATE ON TABLE "public"."v2_async_job_facts" TO "service_role";

REVOKE ALL ON TABLE "public"."v2_async_job_facts" FROM "anon", "authenticated";

COMMENT ON TABLE "public"."v2_async_job_facts" IS 'One row per finished async job (background Responses, provider Batch jobs): time to result from submission to completion, and whether it finished inside its completion window. Written once by the gateway when the job reaches a terminal status.';
