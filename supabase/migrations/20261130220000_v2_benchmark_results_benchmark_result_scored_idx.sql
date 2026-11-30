SET LOCAL lock_timeout = '10s';

-- Scored results by benchmark in result order, for the web-api benchmark rankings
-- (loadBenchmarkRankings), which pages them with order benchmark_id, result_id. Ordered by
-- result_id alone, every page walked the whole primary key: about 77k buffers per load against
-- about 13k with this index.
-- Its own migration, so the SHARE lock it takes on v2_benchmark_results (blocking writes, not
-- reads) lasts only for this build; the table has about 53k rows.
CREATE INDEX IF NOT EXISTS v2_benchmark_results_benchmark_result_scored_idx ON public.v2_benchmark_results USING btree (benchmark_id, result_id)
  WHERE (score_numeric IS NOT NULL);
