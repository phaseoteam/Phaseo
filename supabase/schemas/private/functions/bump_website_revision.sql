CREATE FUNCTION private.bump_website_revision(p_domain text, p_scope text)
RETURNS void LANGUAGE sql SECURITY INVOKER SET search_path = '' AS $$
  -- A bulk import should write each affected counter only once per statement.
  INSERT INTO private.website_revisions AS r
  SELECT p_domain, p_scope, 1, pg_current_xact_id(), statement_timestamp()
  WHERE NOT EXISTS (
    SELECT 1 FROM private.website_revisions
    WHERE domain = p_domain AND scope = p_scope
      AND writer = pg_current_xact_id() AND written_at = statement_timestamp()
  )
  ON CONFLICT (domain, scope) DO UPDATE SET revision = r.revision + 1,
    writer = excluded.writer, written_at = excluded.written_at;
$$;
REVOKE ALL ON FUNCTION private.bump_website_revision(text,text) FROM PUBLIC, anon, authenticated;
