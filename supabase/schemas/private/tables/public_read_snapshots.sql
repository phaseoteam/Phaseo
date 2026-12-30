CREATE TABLE private.public_read_snapshots (
  kind text PRIMARY KEY,
  revision text NOT NULL,
  payload jsonb NOT NULL,
  built_at timestamptz NOT NULL DEFAULT now()
);
REVOKE ALL ON TABLE private.public_read_snapshots FROM PUBLIC, anon, authenticated;
