CREATE TABLE "private"."public_models_page_snapshot" (
  "singleton"       boolean                  NOT NULL DEFAULT true,
  "payload"         jsonb                    NOT NULL,
  "input_signature" text                     NOT NULL,
  "built_at"        timestamp with time zone NOT NULL,
  "valid_until"     timestamp with time zone NOT NULL,
  "build_ms"        integer                  NOT NULL,
  CONSTRAINT "public_models_page_snapshot_pkey" PRIMARY KEY (singleton),
  CONSTRAINT "public_models_page_snapshot_payload_check" CHECK ((jsonb_typeof(payload) = 'array'::text)),
  CONSTRAINT "public_models_page_snapshot_singleton_check" CHECK (singleton)
);

GRANT SELECT ON TABLE "private"."public_models_page_snapshot" TO "service_role";
