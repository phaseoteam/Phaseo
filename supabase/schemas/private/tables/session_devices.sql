CREATE TABLE "private"."session_devices" (
  "session_id"     uuid                     NOT NULL,
  "user_id"        uuid                     NOT NULL,
  "device_hash"    text,
  "ua_family"      text,
  "ip_country"     text,
  "city"           text,
  "first_seen_at"  timestamp with time zone NOT NULL DEFAULT now(),
  "last_seen_at"   timestamp with time zone NOT NULL DEFAULT now(),
  CONSTRAINT "session_devices_pkey" PRIMARY KEY (session_id),
  CONSTRAINT "session_devices_session_id_fkey" FOREIGN KEY (session_id) REFERENCES auth.sessions(id) ON DELETE CASCADE,
  CONSTRAINT "session_devices_user_id_fkey" FOREIGN KEY (user_id) REFERENCES auth.users(id) ON DELETE CASCADE,
  CONSTRAINT "session_devices_hash_format" CHECK (((device_hash IS NULL) OR (device_hash ~ '^[0-9a-f]{64}$'::text))),
  CONSTRAINT "session_devices_field_lengths" CHECK (((char_length(COALESCE(ua_family, ''::text)) <= 64) AND (char_length(COALESCE(ip_country, ''::text)) <= 2) AND (char_length(COALESCE(city, ''::text)) <= 80)))
);

CREATE INDEX "session_devices_user_idx" ON "private"."session_devices" USING btree (user_id, last_seen_at DESC);

ALTER TABLE "private"."session_devices"
  ENABLE ROW LEVEL SECURITY;

COMMENT ON TABLE "private"."session_devices" IS 'The browser behind each signed-in Supabase session, as phaseo.app saw it (browser family, IP country and city from Cloudflare, the device hash): Supabase Auth records our servers, not the visitor. Written by public.session_device_seen; read by the Sessions page (public.list_user_sessions). A row goes when its session ends.';
