-- Time to result for async jobs. Background Responses (OpenAI `background: true`, completion
-- windows soonest / 2h / 8h) and provider Batch jobs (24h) have no generation latency: their
-- submit request only returns a queued handle. The gateway records one fact per job when it
-- reaches a terminal status (submit -> completion, preferring the provider's own timestamps),
-- and get_v2_model_provider_async_turnaround aggregates it per provider and async tier for the
-- provider table: P50/P90 time to result and the share finished inside the window.

CREATE TABLE "public"."v2_async_job_facts" (
  "id"                    uuid                     NOT NULL DEFAULT gen_random_uuid(),
  "workspace_id"          uuid                     NOT NULL,
  "kind"                  text                     NOT NULL,
  "internal_id"           text                     NOT NULL,
  "provider_slug"         text                     NOT NULL,
  "model_slug"            text,
  "api_model_id"          text,
  "async_tier"            text                     NOT NULL,
  "completion_window"     text,
  "outcome"               text                     NOT NULL,
  "request_count"         integer,
  "submitted_at"          timestamp with time zone NOT NULL,
  "upstream_started_at"   timestamp with time zone,
  "upstream_completed_at" timestamp with time zone,
  "observed_completed_at" timestamp with time zone NOT NULL,
  "turnaround_ms"         bigint,
  "timing_source"         text,
  "window_ms"             bigint,
  "within_window"         boolean,
  "created_at"            timestamp with time zone NOT NULL DEFAULT now(),
  CONSTRAINT "v2_async_job_facts_pkey" PRIMARY KEY (id),
  CONSTRAINT "v2_async_job_facts_job_key" UNIQUE (workspace_id, kind, internal_id),
  CONSTRAINT "v2_async_job_facts_async_tier_check" CHECK ((async_tier = ANY (ARRAY['background_soonest'::text, 'background_2h'::text, 'background_8h'::text, 'batch'::text]))),
  CONSTRAINT "v2_async_job_facts_kind_check" CHECK ((kind = ANY (ARRAY['response'::text, 'batch'::text]))),
  CONSTRAINT "v2_async_job_facts_outcome_check" CHECK ((outcome = ANY (ARRAY['completed'::text, 'failed'::text, 'expired'::text, 'cancelled'::text, 'incomplete'::text]))),
  CONSTRAINT "v2_async_job_facts_timing_source_check" CHECK ((timing_source = ANY (ARRAY['upstream'::text, 'observed'::text]))),
  CONSTRAINT "v2_async_job_facts_workspace_id_fkey" FOREIGN KEY (workspace_id) REFERENCES public.workspaces(id) ON DELETE CASCADE
);

ALTER TABLE "public"."v2_async_job_facts"
  ENABLE ROW LEVEL SECURITY;

CREATE INDEX v2_async_job_facts_model_tier_idx ON public.v2_async_job_facts USING btree (model_slug, async_tier, observed_completed_at DESC);

CREATE POLICY "service_role_full_access" ON "public"."v2_async_job_facts"
  FOR ALL
  TO "service_role"
  USING (true)
  WITH CHECK (true);

GRANT DELETE, INSERT, MAINTAIN, REFERENCES, SELECT, TRIGGER, TRUNCATE, UPDATE ON TABLE "public"."v2_async_job_facts" TO "service_role";

REVOKE ALL ON TABLE "public"."v2_async_job_facts" FROM "anon", "authenticated";

COMMENT ON TABLE "public"."v2_async_job_facts" IS 'One row per finished async job (background Responses, provider Batch jobs): time to result from submission to completion, and whether it finished inside its completion window. Written once by the gateway when the job reaches a terminal status.';

CREATE OR REPLACE FUNCTION public.get_v2_model_provider_async_turnaround (
  p_model_slug  text,
  p_window_days integer DEFAULT 7,
  p_min_jobs    integer DEFAULT 20
)
  RETURNS TABLE (
    provider_id       text,
    async_tier        text,
    jobs              bigint,
    completed_jobs    bigint,
    p50_turnaround_ms numeric,
    p90_turnaround_ms numeric,
    within_window_pct numeric,
    last_completed_at timestamp with time zone
  )
  LANGUAGE sql
  STABLE
  SECURITY DEFINER
  SET search_path TO ''
  AS $function$
  with params as (
    select
      model.model_slug,
      greatest(1, least(coalesce(p_window_days, 7), 90))::integer as window_days,
      greatest(1, coalesce(p_min_jobs, 20))::integer as min_jobs,
      now() as now_ts
    from public.v2_models model
    where model.model_slug = lower(trim(p_model_slug))
      and model.hidden = false
      and model.status <> 'disabled'
  ),
  aggregates as (
    select
      fact.provider_slug as provider_id,
      fact.async_tier,
      count(*)::bigint as jobs,
      count(*) filter (where fact.outcome = 'completed')::bigint as completed_jobs,
      percentile_cont(0.5) within group (order by fact.turnaround_ms)
        filter (where fact.outcome = 'completed' and fact.turnaround_ms is not null)::numeric as p50_turnaround_ms,
      percentile_cont(0.9) within group (order by fact.turnaround_ms)
        filter (where fact.outcome = 'completed' and fact.turnaround_ms is not null)::numeric as p90_turnaround_ms,
      -- Cancelled jobs are the customer's doing, not the provider's, so they are not counted.
      count(*) filter (where fact.outcome <> 'cancelled' and fact.within_window is true)::numeric as within_window_jobs,
      count(*) filter (where fact.outcome <> 'cancelled' and fact.within_window is not null)::numeric as windowed_jobs,
      max(fact.observed_completed_at) filter (where fact.outcome = 'completed') as last_completed_at,
      max(params.min_jobs) as min_jobs
    from public.v2_async_job_facts fact
    join params on fact.model_slug = params.model_slug
    where fact.observed_completed_at >= params.now_ts - make_interval(days => params.window_days)
    group by fact.provider_slug, fact.async_tier
  )
  select
    aggregate.provider_id,
    aggregate.async_tier,
    aggregate.jobs,
    aggregate.completed_jobs,
    case when aggregate.completed_jobs >= aggregate.min_jobs then round(aggregate.p50_turnaround_ms, 0) else null end,
    case when aggregate.completed_jobs >= aggregate.min_jobs then round(aggregate.p90_turnaround_ms, 0) else null end,
    case when aggregate.windowed_jobs >= aggregate.min_jobs
      then round(aggregate.within_window_jobs / aggregate.windowed_jobs * 100, 2)
      else null end,
    aggregate.last_completed_at
  from aggregates aggregate
  order by aggregate.jobs desc, aggregate.provider_id, aggregate.async_tier;
$function$;

GRANT EXECUTE ON FUNCTION "public"."get_v2_model_provider_async_turnaround"(text, integer, integer) TO "service_role";

COMMENT ON FUNCTION "public"."get_v2_model_provider_async_turnaround"(text, integer, integer) IS 'Time to result for async jobs (background Responses windows, provider Batch) per provider and async tier: P50/P90 turnaround of completed jobs and the share of finished, failed or expired jobs completed inside their window. Percentiles are null below p_min_jobs completed jobs; the share is null below p_min_jobs non-cancelled jobs.';

REVOKE ALL ON FUNCTION "public"."get_v2_model_provider_async_turnaround"(text, integer, integer) FROM "postgres";

GRANT EXECUTE ON FUNCTION "public"."get_v2_model_provider_async_turnaround"(text, integer, integer) TO "postgres";

REVOKE ALL ON FUNCTION "public"."get_v2_model_provider_async_turnaround"(text, integer, integer) FROM PUBLIC, "anon", "authenticated";
