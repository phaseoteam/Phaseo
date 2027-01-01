CREATE TABLE "private"."step_up_challenges" (
  "id"             uuid                     NOT NULL DEFAULT gen_random_uuid(),
  "user_id"        uuid                     NOT NULL,
  "session_id"     uuid                     NOT NULL,
  "purpose"        text                     NOT NULL,
  "assessment_id"  uuid,
  "code_hash"      text                     NOT NULL,
  "attempts"       integer                  NOT NULL DEFAULT 0,
  "created_at"     timestamp with time zone NOT NULL DEFAULT now(),
  "expires_at"     timestamp with time zone NOT NULL,
  "consumed_at"    timestamp with time zone,
  CONSTRAINT "step_up_challenges_pkey" PRIMARY KEY (id),
  CONSTRAINT "step_up_challenges_user_id_fkey" FOREIGN KEY (user_id) REFERENCES auth.users(id) ON DELETE CASCADE,
  CONSTRAINT "step_up_challenges_assessment_id_fkey" FOREIGN KEY (assessment_id) REFERENCES private.purchase_risk_assessments(id) ON DELETE CASCADE,
  CONSTRAINT "step_up_challenges_purpose_check" CHECK ((purpose = ANY (ARRAY['purchase'::text, 'action'::text]))),
  CONSTRAINT "step_up_challenges_code_hash_format" CHECK ((code_hash ~ '^[0-9a-f]{64}$'::text))
);

CREATE INDEX "step_up_challenges_user_created_idx" ON "private"."step_up_challenges" USING btree (user_id, created_at DESC);

ALTER TABLE "private"."step_up_challenges"
  ENABLE ROW LEVEL SECURITY;

COMMENT ON TABLE "private"."step_up_challenges" IS '"Confirm it''s you" email codes (hashed), each tied to the session that asked for it: 10 minutes, 5 tries, one use (public.step_up_email_start / step_up_email_verify).';
