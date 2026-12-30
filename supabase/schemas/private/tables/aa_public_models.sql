CREATE TABLE private.aa_public_models (
  snapshot_id uuid NOT NULL REFERENCES public.artificial_analysis_public_snapshots(snapshot_id) ON DELETE CASCADE,
  source_id text NOT NULL,
  model_slug text NOT NULL,
  data jsonb NOT NULL,
  PRIMARY KEY (snapshot_id, source_id)
);
REVOKE ALL ON TABLE private.aa_public_models FROM PUBLIC, anon, authenticated;
GRANT SELECT ON TABLE private.aa_public_models TO service_role;
