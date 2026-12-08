CREATE TABLE "public"."signup_domain_blocklist" (
  "domain"     text                     NOT NULL,
  "enabled"    boolean                  NOT NULL DEFAULT true,
  "note"       text,
  "created_at" timestamp with time zone NOT NULL DEFAULT now(),
  "created_by" uuid,
  "updated_at" timestamp with time zone NOT NULL DEFAULT now(),
  "updated_by" uuid,
  CONSTRAINT "signup_domain_blocklist_domain_format" CHECK (((domain = lower(domain)) AND (char_length(domain) <= 253) AND (domain ~ '^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$'::text))),
  CONSTRAINT "signup_domain_blocklist_note_length" CHECK (((note IS NULL) OR (char_length(note) <= 500))),
  CONSTRAINT "signup_domain_blocklist_pkey" PRIMARY KEY (domain)
);

ALTER TABLE "public"."signup_domain_blocklist"
  ENABLE ROW LEVEL SECURITY;

CREATE POLICY "deny_direct_client_access" ON "public"."signup_domain_blocklist"
  AS RESTRICTIVE
  FOR ALL
  TO "anon", "authenticated"
  USING (false)
  WITH CHECK (false);

COMMENT ON TABLE "public"."signup_domain_blocklist" IS 'Throwaway email domains. A workspace whose owner signs up with one (or a subdomain of one) starts restricted. Disable a row instead of deleting it.';

REVOKE ALL ON TABLE "public"."signup_domain_blocklist" FROM "anon", "authenticated", "service_role";

GRANT INSERT, SELECT, UPDATE ON TABLE "public"."signup_domain_blocklist" TO "service_role";
