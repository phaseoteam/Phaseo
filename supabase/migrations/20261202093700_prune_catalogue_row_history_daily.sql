-- phaseo:allow-destructive-migration reason: replaces the body of the existing scoped catalogue-history prune job (it still contains DELETE FROM for benchmark-result UPDATE rows only); the migration itself deletes nothing
-- Make the catalogue row history prune job cheap and run it daily.
-- * Drop rule 1 (updated_at-only benchmark rewrites from before #3515). That backlog is fully pruned in prod
--   (0 of 39,114 benchmark UPDATE rows on 2026-12-02) and no new ones are recorded, yet every hourly run still
--   compared the full before/after JSON of every benchmark UPDATE row: ~13.6k pages and 2-8 s (31 s once) per run.
-- * Drop the same JSON comparison from the per-model floor in rule 2, for the same reason.
-- * Run once a day at 04:23 UTC instead of hourly. The busiest day added 3,025 benchmark UPDATE rows, so one
--   batch of 5,000 a day keeps up once rows start passing 90 days old.
set local lock_timeout = '5s';
set local statement_timeout = '60s';

CREATE OR REPLACE FUNCTION private.prune_catalogue_row_history (
  p_batch_size integer DEFAULT 5000
)
  RETURNS integer
  LANGUAGE plpgsql
  SECURITY DEFINER
  SET search_path TO ''
  SET statement_timeout TO '60s'
  SET lock_timeout TO '5s'
  AS $function$
declare
  v_cursor bigint;
  v_ids bigint[];
  v_deleted integer;
begin
  if p_batch_size is null or p_batch_size < 1 or p_batch_size > 10000 then
    raise exception 'Catalogue history prune batch size must be between 1 and 10000';
  end if;

  -- Never delete a row the catalogue notification capture has not read yet.
  select c.last_history_event_id into v_cursor
  from public.catalogue_notification_cursors c
  where c.source = 'v2_catalogue_row_history';
  if v_cursor is null then
    return 0;
  end if;

  -- Benchmark-result changes older than 90 days, but only those the admin model history view can no longer
  -- show: it lists each model's newest 100 non-baseline rows, so a row is removed only when its model has at
  -- least 100 newer non-baseline rows. Deleting such rows never moves an older row into that window.
  -- The old index range (table_name, recorded_at) is read first, so a run with nothing to prune reads no JSON.
  -- (The updated_at-only rewrite backlog from before #3515 is fully pruned and no new ones are recorded.)
  select coalesce(array_agg(o.event_id), '{}') into v_ids
  from (
    with old as (
      select h.event_id, h.model_slug
      from public.v2_catalogue_row_history h
      where h.table_name = 'v2_benchmark_results'
        and h.operation = 'UPDATE'
        and h.recorded_at < now() - interval '90 days'
        and h.event_id <= v_cursor
    ),
    floors as (
      select m.model_slug,
        (select n.event_id
         from public.v2_catalogue_row_history n
         where n.model_slug = m.model_slug and n.operation <> 'BASELINE'
         order by n.event_id desc
         offset 99 limit 1) as floor_event_id
      from (select distinct old.model_slug from old where old.model_slug is not null) m
    )
    select old.event_id
    from old
    left join floors f on f.model_slug = old.model_slug
    where old.model_slug is null or old.event_id < f.floor_event_id
    order by old.event_id
    limit p_batch_size
  ) o;

  if cardinality(v_ids) = 0 then
    return 0;
  end if;

  perform pg_catalog.set_config('phaseo.catalogue_history_prune', 'on', true);
  delete from public.v2_catalogue_row_history h
  where h.event_id = any (v_ids)
    and h.table_name = 'v2_benchmark_results'
    and h.operation = 'UPDATE';
  get diagnostics v_deleted = row_count;
  perform pg_catalog.set_config('phaseo.catalogue_history_prune', 'off', true);
  return v_deleted;
end;
$function$;

COMMENT ON FUNCTION private.prune_catalogue_row_history(integer) IS 'Bounded deletion of benchmark-result UPDATE history only: changes older than 90 days that fall outside the newest 100 non-baseline rows per model. Skips rows the notification capture has not read. Every other history row is kept.';

do $$
begin
  if exists (select 1 from cron.job where jobname = 'prune-catalogue-row-history') then
    perform cron.unschedule('prune-catalogue-row-history');
  end if;
end
$$;

select cron.schedule('prune-catalogue-row-history', '23 4 * * *',
  $job$set statement_timeout = '60s'; set lock_timeout = '5s'; select private.prune_catalogue_row_history(5000);$job$);
