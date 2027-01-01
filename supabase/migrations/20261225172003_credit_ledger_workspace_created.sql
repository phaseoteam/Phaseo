-- Standalone concurrent build so wallet writes can continue. Run outside a transaction.
-- After an interrupted build, inspect pg_index.indisvalid before retrying.
CREATE INDEX CONCURRENTLY credit_ledger_workspace_created_idx ON public.credit_ledger USING btree (workspace_id, created_at);
