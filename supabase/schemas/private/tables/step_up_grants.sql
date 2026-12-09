CREATE TABLE "private"."step_up_grants" (
  "id"             uuid                     NOT NULL DEFAULT gen_random_uuid(),
  "user_id"        uuid                     NOT NULL,
  "session_id"     uuid                     NOT NULL,
  "purpose"        text                     NOT NULL,
  "assessment_id"  uuid,
  "method"         text                     NOT NULL,
  "granted_at"     timestamp with time zone NOT NULL DEFAULT now(),
  "expires_at"     timestamp with time zone NOT NULL,
  CONSTRAINT "step_up_grants_pkey" PRIMARY KEY (id),
  CONSTRAINT "step_up_grants_user_id_fkey" FOREIGN KEY (user_id) REFERENCES auth.users(id) ON DELETE CASCADE,
  CONSTRAINT "step_up_grants_purpose_check" CHECK ((purpose = ANY (ARRAY['purchase'::text, 'action'::text]))),
  CONSTRAINT "step_up_grants_method_check" CHECK ((method = 'email'::text))
);

CREATE INDEX "step_up_grants_session_idx" ON "private"."step_up_grants" USING btree (session_id, purpose, expires_at DESC);

ALTER TABLE "private"."step_up_grants"
  ENABLE ROW LEVEL SECURITY;

COMMENT ON TABLE "private"."step_up_grants" IS 'A confirmed "Confirm it''s you" email code: lets that session go on for 10 minutes: purpose ''action'' covers the sensitive actions in settings, ''purchase'' a purchase (with assessment_id, that one purchase). Authenticator-app confirmations need no row: they are read from the session token''s own sign-in methods.';
