-- Catalogue read contracts. Snapshot writes are rolled back.
begin;
set local statement_timeout = '30s';
set local work_mem = '1MB';

do $test$
declare
  difference_count bigint;
  expected_payload jsonb;
  actual_payload jsonb;
begin
  if not exists (
    select 1 from pg_proc
    -- The live build carries it; the RPC itself serves the snapshot or calls the live build.
    where oid = 'public.get_public_models_page_payload_live(text,text,text)'::regprocedure
      and 'work_mem=16MB' = any(proconfig)
  ) then
    raise exception 'Catalogue work memory must be scoped to the payload RPC';
  end if;
  with original as materialized (
    select payload from public.get_public_models_page_rows() payload
  ), wrapped as materialized (
    select payload - 'license' - 'release_date' - 'announcement_date'
    from jsonb_array_elements(public.get_public_models_page_payload()) payload
  )
  select count(*) into difference_count from (
    (select * from original except all select * from wrapped)
    union all
    (select * from wrapped except all select * from original)
  ) differences;
  if difference_count <> 0 then raise exception 'Catalogue payload differs from row RPC'; end if;

  select coalesce(
    jsonb_agg(
      payload || jsonb_build_object(
        'license', nullif(btrim(model.license), ''),
        'release_date', model.released_at,
        'announcement_date', model.announced_at
      ) order by
        floor(nullif(payload->>'primary_timestamp', '')::numeric / 86400000) desc nulls last,
        model.created_at desc nulls last,
        position
    ),
    '[]'::jsonb
  )
  into expected_payload
  from public.get_public_models_page_rows() with ordinality as rows(payload, position)
  left join public.v2_models model on model.model_slug = payload->>'model_id';

  select public.get_public_models_page_payload() into actual_payload;
  if current_setting('work_mem') <> '1MB' then
    raise exception 'Catalogue payload RPC changed the caller work memory';
  end if;
  if actual_payload <> expected_payload then
    raise exception 'Catalogue payload is not ordered by lifecycle day and catalogue availability';
  end if;

  with original as materialized (
    select payload from public.get_v2_public_models_page_rows('us', 'standard') payload
  ), wrapped as materialized (
    select payload - 'license' - 'release_date' - 'announcement_date'
    from jsonb_array_elements(public.get_public_models_page_payload('us', 'standard')) payload
  )
  select count(*) into difference_count from (
    (select * from original except all select * from wrapped)
    union all
    (select * from wrapped except all select * from original)
  ) differences;
  if difference_count <> 0 then raise exception 'Scoped catalogue payload differs from row RPC'; end if;

  select coalesce(
    jsonb_agg(
      payload || jsonb_build_object(
        'license', nullif(btrim(model.license), ''),
        'release_date', model.released_at,
        'announcement_date', model.announced_at
      ) order by
        floor(nullif(payload->>'primary_timestamp', '')::numeric / 86400000) desc nulls last,
        model.created_at desc nulls last,
        position
    ),
    '[]'::jsonb
  )
  into expected_payload
  from public.get_v2_public_models_page_rows('us', 'standard')
    with ordinality as rows(payload, position)
  left join public.v2_models model on model.model_slug = payload->>'model_id';

  select public.get_public_models_page_payload('us', 'standard') into actual_payload;
  if actual_payload <> expected_payload then
    raise exception 'Scoped catalogue payload is not ordered by lifecycle day and catalogue availability';
  end if;

  with original as materialized (
    select to_jsonb(row) payload from public.get_monitor_model_rows(false) row
  ), wrapped as materialized (
    select payload - 'model_license' from jsonb_array_elements(public.get_public_monitor_rows_payload()) payload
  )
  select count(*) into difference_count from (
    (select * from original except all select * from wrapped)
    union all
    (select * from wrapped except all select * from original)
  ) differences;
  if difference_count <> 0 then raise exception 'Monitor payload differs from row RPC'; end if;

  -- Exercise the new paths against the actual replay schema as well as the
  -- isolated fixture. No catalogue rows are needed to catch invalid joins.
  perform public.get_public_read_revision('subscriptions');
  perform public.get_public_read_revision('pricing');
  perform public.resolve_visible_model('fixture/unknown');
  assert jsonb_typeof(public.get_public_read_snapshot('monitor_compact')) = 'array';
  assert jsonb_typeof(public.get_public_read_snapshot('monitor')) = 'array';
  select coalesce(jsonb_agg(d order by d.benchmark_id), '[]'::jsonb) into expected_payload
    from public.get_benchmark_directory() d;
  assert public.get_public_read_snapshot('benchmarks') = expected_payload;

  if has_function_privilege('anon', 'public.get_public_models_page_payload(text,text,text)', 'EXECUTE')
    or has_function_privilege('authenticated', 'public.get_public_models_page_payload(text,text,text)', 'EXECUTE')
    or has_function_privilege('anon', 'public.get_public_models_page_payload_live(text,text,text)', 'EXECUTE')
    or has_function_privilege('authenticated', 'public.get_public_models_page_payload_live(text,text,text)', 'EXECUTE')
    or has_function_privilege('anon', 'public.get_public_monitor_rows_payload()', 'EXECUTE')
    or has_function_privilege('authenticated', 'public.get_public_monitor_rows_payload()', 'EXECUTE') then
    raise exception 'Bulk payload RPCs must remain service-role only';
  end if;
end;
$test$;
rollback;
