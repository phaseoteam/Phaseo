-- Website cache revisions are independent of the gateway's compiled routing catalogue.
-- Empty scope covers shared inputs. The aggregate pricing scope also sees model edits.
CREATE TABLE private.website_revisions (
  domain text NOT NULL,
  scope text NOT NULL,
  revision bigint NOT NULL,
  writer xid8 NOT NULL,
  written_at timestamptz NOT NULL,
  PRIMARY KEY (domain, scope)
);
ALTER TABLE private.website_revisions ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON private.website_revisions FROM PUBLIC, anon, authenticated, service_role;
