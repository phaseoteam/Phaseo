CREATE TABLE "private"."step_up_preferences" (
  "user_id"     uuid                     NOT NULL,
  "actions"     text[]                   NOT NULL DEFAULT '{}'::text[],
  "updated_at"  timestamp with time zone NOT NULL DEFAULT now(),
  CONSTRAINT "step_up_preferences_pkey" PRIMARY KEY (user_id),
  CONSTRAINT "step_up_preferences_user_id_fkey" FOREIGN KEY (user_id) REFERENCES auth.users(id) ON DELETE CASCADE,
  CONSTRAINT "step_up_preferences_actions_check" CHECK ((actions <@ ARRAY['purchases'::text, 'api_keys'::text, 'provider_keys'::text, 'payment_methods'::text, 'deletions'::text, 'members'::text]))
);

ALTER TABLE "private"."step_up_preferences"
  ENABLE ROW LEVEL SECURITY;

COMMENT ON TABLE "private"."step_up_preferences" IS 'The actions a person asked to "Confirm it''s you" before (Security settings). ''purchases'' means every purchase, not only the ones the risk score flags; the others are off unless listed.';
