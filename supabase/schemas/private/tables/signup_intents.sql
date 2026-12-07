CREATE TABLE "private"."signup_intents" (
  "email"      text                     NOT NULL,
  "issued_at"  timestamp with time zone NOT NULL DEFAULT now(),
  "expires_at" timestamp with time zone NOT NULL,
  "used_at"    timestamp with time zone,
  CONSTRAINT "signup_intents_email_format" CHECK (((email = lower(email)) AND (char_length(email) <= 320) AND ("position"(email, '@'::text) > 1))),
  CONSTRAINT "signup_intents_pkey" PRIMARY KEY (email)
);

ALTER TABLE "private"."signup_intents"
  ENABLE ROW LEVEL SECURITY;

COMMENT ON TABLE "private"."signup_intents" IS 'Short-lived passes for email-and-password sign-ups. The phaseo.app sign-up form issues one after its Turnstile check (public.issue_signup_intent); the before-user-created auth hook uses it up. One row per address, overwritten by the next pass.';
