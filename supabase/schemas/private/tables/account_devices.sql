CREATE TABLE "private"."account_devices" (
  "user_id"        uuid                     NOT NULL,
  "device_hash"    text                     NOT NULL,
  "ua_family"      text,
  "ip_country"     text,
  "time_zone"      text,
  "first_seen_at"  timestamp with time zone NOT NULL DEFAULT now(),
  "last_seen_at"   timestamp with time zone NOT NULL DEFAULT now(),
  CONSTRAINT "account_devices_pkey" PRIMARY KEY (user_id, device_hash),
  CONSTRAINT "account_devices_user_id_fkey" FOREIGN KEY (user_id) REFERENCES auth.users(id) ON DELETE CASCADE,
  CONSTRAINT "account_devices_hash_format" CHECK ((device_hash ~ '^[0-9a-f]{64}$'::text)),
  CONSTRAINT "account_devices_field_lengths" CHECK (((char_length(COALESCE(ua_family, ''::text)) <= 64) AND (char_length(COALESCE(ip_country, ''::text)) <= 2) AND (char_length(COALESCE(time_zone, ''::text)) <= 64)))
);

CREATE INDEX "account_devices_user_last_seen_idx" ON "private"."account_devices" USING btree (user_id, last_seen_at DESC);

ALTER TABLE "private"."account_devices"
  ENABLE ROW LEVEL SECURITY;

COMMENT ON TABLE "private"."account_devices" IS 'Browsers each person has used phaseo.app from (a hash of a random id the browser keeps), with the browser family, IP country and time zone last seen. Written at most once a day per browser (public.account_device_seen). Supabase Auth records our servers, not the visitor, so this is the only device and location history; the purchase risk score reads it.';
