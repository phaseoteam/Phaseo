CREATE TABLE "private"."key_spike_events" (
  "id"             uuid                     NOT NULL DEFAULT gen_random_uuid(),
  "workspace_id"   uuid                     NOT NULL,
  "key_id"         uuid                     NOT NULL,
  "action"         text                     NOT NULL,
  "recent_nanos"   bigint                   NOT NULL,
  "baseline_nanos" bigint                   NOT NULL,
  "fired_at"       timestamp with time zone NOT NULL DEFAULT now(),
  CONSTRAINT "key_spike_events_pkey" PRIMARY KEY (id),
  CONSTRAINT "key_spike_events_workspace_id_fkey" FOREIGN KEY (workspace_id) REFERENCES public.workspaces(id) ON DELETE CASCADE,
  CONSTRAINT "key_spike_events_key_id_fkey" FOREIGN KEY (key_id) REFERENCES public.keys(id) ON DELETE CASCADE,
  CONSTRAINT "key_spike_events_action_check" CHECK ((action = ANY (ARRAY['alert'::text, 'paused'::text])))
);

CREATE INDEX "key_spike_events_key_fired_idx" ON "private"."key_spike_events" USING btree (key_id, fired_at DESC);

CREATE INDEX "key_spike_events_workspace_fired_idx" ON "private"."key_spike_events" USING btree (workspace_id, fired_at DESC);

ALTER TABLE "private"."key_spike_events"
  ENABLE ROW LEVEL SECURITY;

COMMENT ON TABLE "private"."key_spike_events" IS 'Each time spike protection alerted about or paused an API key: spend in the last hour against its usual hourly spend over the week before.';
