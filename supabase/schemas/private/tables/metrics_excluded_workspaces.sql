CREATE TABLE "private"."metrics_excluded_workspaces" (
  "workspace_id"  uuid                     NOT NULL,
  "reason"        text                     NOT NULL,
  "created_at"    timestamp with time zone NOT NULL DEFAULT now(),
  CONSTRAINT "metrics_excluded_workspaces_pkey" PRIMARY KEY (workspace_id),
  CONSTRAINT "metrics_excluded_workspaces_workspace_id_fkey" FOREIGN KEY (workspace_id) REFERENCES public.workspaces(id) ON DELETE CASCADE,
  CONSTRAINT "metrics_excluded_workspaces_reason_length" CHECK ((char_length(reason) >= 1) AND (char_length(reason) <= 200))
);

ALTER TABLE "private"."metrics_excluded_workspaces"
  ENABLE ROW LEVEL SECURITY;

COMMENT ON TABLE "private"."metrics_excluded_workspaces" IS 'Workspaces left out of growth and revenue metrics (test, demo or partner accounts), on top of every workspace owned by a Phaseo admin, which public.internal_growth_funnel always leaves out. Added by hand with a reason.';
