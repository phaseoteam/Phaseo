CREATE TABLE "private"."email_code_attempts" (
  "email"         text                     NOT NULL,
  "code_failures" integer                  NOT NULL DEFAULT 0,
  "day_start"     date                     NOT NULL DEFAULT (now() AT TIME ZONE 'utc')::date,
  "day_failures"  integer                  NOT NULL DEFAULT 0,
  "updated_at"    timestamp with time zone NOT NULL DEFAULT now(),
  CONSTRAINT "email_code_attempts_email_format" CHECK (((email = lower(email)) AND (char_length(email) <= 320) AND ("position"(email, '@'::text) > 1))),
  CONSTRAINT "email_code_attempts_pkey" PRIMARY KEY (email)
);

ALTER TABLE "private"."email_code_attempts"
  ENABLE ROW LEVEL SECURITY;

COMMENT ON TABLE "private"."email_code_attempts" IS 'Tries at sign-up confirmation codes per address (public.email_code_guard), counted before each check: at most 5 per code sent and 20 per UTC day. Supabase Auth only limits code checks per IP, and the web app checks codes from its own servers. Counts go back to zero once the address is confirmed.';
