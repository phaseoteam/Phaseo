-- Match the worker's oldest-first SKIP LOCKED scan. Keep the availability
-- index for queues dominated by deferred retries. Run outside a transaction.
CREATE INDEX CONCURRENTLY v2_analytics_outbox_claim_order_idx ON public.v2_analytics_outbox USING btree (occurred_at, request_event_id)
  WHERE (status = ANY (ARRAY['pending'::text, 'failed'::text]));
