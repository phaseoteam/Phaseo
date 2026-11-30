SET LOCAL lock_timeout = '10s';

-- Routes by the provider's own model id. The web-api model notice (/models/:id/notice), the
-- rankings and provider pages look routes up by provider_model_slug, which no index covered:
-- each lookup bitmap-scanned every active route (about 1,400) and filtered, about 500 buffers
-- against 3 with this index.
-- Its own migration, so the SHARE lock it takes on v2_model_provider_routes (blocking writes, not
-- reads) lasts only for this build; the table has about 7.5k rows.
CREATE INDEX IF NOT EXISTS v2_model_provider_routes_provider_model_slug_idx ON public.v2_model_provider_routes USING btree (provider_model_slug);
