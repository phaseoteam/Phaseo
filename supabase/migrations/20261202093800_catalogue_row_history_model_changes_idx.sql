SET LOCAL lock_timeout = '10s';

-- Each model's non-baseline history rows, newest first. The daily catalogue history prune finds, for every model
-- with rows older than 90 days, the event id of its 100th-newest non-baseline row (the admin model history view's
-- window). With only (model_slug, event_id DESC) that lookup fetched every candidate heap row to check operation:
-- simulated against prod with a 60-day cutoff it took 5 s and 30k buffers for 387 models. This partial index
-- answers it with an index-only scan.
-- Its own migration, so the SHARE lock it takes on v2_catalogue_row_history (blocking writes, not reads) lasts
-- only for this build; the table has about 181k rows.
CREATE INDEX IF NOT EXISTS v2_catalogue_row_history_model_changes_idx ON public.v2_catalogue_row_history USING btree (model_slug, event_id DESC) WHERE (operation <> 'BASELINE'::text);
