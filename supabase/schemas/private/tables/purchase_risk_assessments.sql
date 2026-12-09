CREATE TABLE "private"."purchase_risk_assessments" (
  "id"               uuid                     NOT NULL DEFAULT gen_random_uuid(),
  "created_at"       timestamp with time zone NOT NULL DEFAULT now(),
  "user_id"          uuid                     NOT NULL,
  "workspace_id"     uuid                     NOT NULL,
  "session_id"       uuid,
  "flow"             text                     NOT NULL,
  "amount_cents"     integer                  NOT NULL,
  "score"            integer                  NOT NULL,
  "band"             text                     NOT NULL,
  "signals"          jsonb                    NOT NULL DEFAULT '[]'::jsonb,
  "context"          jsonb                    NOT NULL DEFAULT '{}'::jsonb,
  "outcome"          text                     NOT NULL,
  "verified_at"      timestamp with time zone,
  "verified_method"  text,
  CONSTRAINT "purchase_risk_assessments_pkey" PRIMARY KEY (id),
  CONSTRAINT "purchase_risk_assessments_user_id_fkey" FOREIGN KEY (user_id) REFERENCES auth.users(id) ON DELETE CASCADE,
  CONSTRAINT "purchase_risk_assessments_workspace_id_fkey" FOREIGN KEY (workspace_id) REFERENCES public.workspaces(id) ON DELETE CASCADE,
  CONSTRAINT "purchase_risk_assessments_flow_check" CHECK ((flow = ANY (ARRAY['saved_card'::text, 'checkout'::text]))),
  CONSTRAINT "purchase_risk_assessments_band_check" CHECK ((band = ANY (ARRAY['allow'::text, 'confirm'::text, 'confirm_fresh'::text, 'hold'::text]))),
  CONSTRAINT "purchase_risk_assessments_outcome_check" CHECK ((outcome = ANY (ARRAY['allowed'::text, 'step_up_required'::text, 'verified'::text, 'held'::text]))),
  CONSTRAINT "purchase_risk_assessments_method_check" CHECK (((verified_method IS NULL) OR (verified_method = ANY (ARRAY['email'::text, 'totp'::text])))),
  CONSTRAINT "purchase_risk_assessments_amount_check" CHECK ((amount_cents > 0)),
  CONSTRAINT "purchase_risk_assessments_score_check" CHECK (((score >= 0) AND (score <= 100)))
);

CREATE INDEX "purchase_risk_assessments_user_created_idx" ON "private"."purchase_risk_assessments" USING btree (user_id, created_at DESC);

CREATE INDEX "purchase_risk_assessments_workspace_created_idx" ON "private"."purchase_risk_assessments" USING btree (workspace_id, created_at DESC);

ALTER TABLE "private"."purchase_risk_assessments"
  ENABLE ROW LEVEL SECURITY;

COMMENT ON TABLE "private"."purchase_risk_assessments" IS 'One row per credit purchase attempt from phaseo.app: the risk score, the signals behind it, the request context (IP country, time zones, browser family; no IP address) and what happened (allowed, sent to "Confirm it''s you", confirmed, or held). Kept to tune the score.';
