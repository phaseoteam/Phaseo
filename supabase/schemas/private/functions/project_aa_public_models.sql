CREATE OR REPLACE FUNCTION private.project_aa_public_models(p_snapshot_id uuid, p_payload jsonb)
RETURNS void LANGUAGE sql SECURITY DEFINER SET search_path = ''
AS $$
  INSERT INTO private.aa_public_models(snapshot_id, source_id, model_slug, data)
  SELECT p_snapshot_id, m->>'id', owner->>'model_id', m - 'sourceData'
  FROM jsonb_array_elements(p_payload->'models') m
  JOIN jsonb_array_elements(p_payload->'matching'->'sources') owner ON owner->>'id' = m->>'id'
  WHERE owner->>'model_id' IS NOT NULL
  ON CONFLICT (snapshot_id, source_id) DO NOTHING;
$$;
REVOKE ALL ON FUNCTION private.project_aa_public_models(uuid,jsonb) FROM PUBLIC, anon, authenticated;
