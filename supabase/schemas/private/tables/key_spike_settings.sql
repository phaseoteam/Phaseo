CREATE TABLE "private"."key_spike_settings" (
  "workspace_id" uuid                     NOT NULL,
  "mode"         text                     NOT NULL DEFAULT 'pause'::text,
  "updated_by"   uuid,
  "updated_at"   timestamp with time zone NOT NULL DEFAULT now(),
  CONSTRAINT "key_spike_settings_pkey" PRIMARY KEY (workspace_id),
  CONSTRAINT "key_spike_settings_workspace_id_fkey" FOREIGN KEY (workspace_id) REFERENCES public.workspaces(id) ON DELETE CASCADE,
  CONSTRAINT "key_spike_settings_mode_check" CHECK ((mode = ANY (ARRAY['pause'::text, 'alert'::text, 'off'::text])))
);

ALTER TABLE "private"."key_spike_settings"
  ENABLE ROW LEVEL SECURITY;

COMMENT ON TABLE "private"."key_spike_settings" IS 'Spike protection for a workspace''s API keys (public.sweep_key_spikes): pause (alert, and pause a key at a much bigger spike; the default, also with no row), alert (alert only) or off.';
