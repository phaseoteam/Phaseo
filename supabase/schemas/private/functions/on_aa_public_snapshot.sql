CREATE OR REPLACE FUNCTION private.on_aa_public_snapshot()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
BEGIN
  IF TG_OP = 'UPDATE' THEN
    DELETE FROM private.aa_public_models WHERE snapshot_id = OLD.snapshot_id;
  END IF;
  PERFORM private.project_aa_public_models(NEW.snapshot_id, NEW.payload);
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION private.on_aa_public_snapshot() FROM PUBLIC, anon, authenticated;
