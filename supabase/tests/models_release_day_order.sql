-- Run after the migration against a database with catalogue RPCs installed.
begin;
set local statement_timeout = '60s';

do $test$
declare
  actual text[];
  bad_order bigint;
  scoped boolean;
begin
  select array_agg(name order by floor(extract(epoch from released_at) / 86400) desc,
    created_at desc) into actual
  from (values
    ('added-later', '2026-12-11 04:00:00+00'::timestamptz, '2026-12-11 17:00:00+00'::timestamptz),
    ('added-earlier', '2026-12-11 23:00:00+00'::timestamptz, '2026-12-11 16:00:00+00'::timestamptz),
    ('next-day', '2026-12-12 00:00:00+00'::timestamptz, '2026-12-10 00:00:00+00'::timestamptz)
  ) as fixture(name, released_at, created_at);
  if actual <> array['next-day', 'added-later', 'added-earlier'] then
    raise exception 'UTC release-day ordering failed: %', actual;
  end if;

  foreach scoped in array array[false, true] loop
    with rows as (
      select value as payload, ordinality as position
      from jsonb_array_elements(case when scoped
        then public.get_public_models_page_payload_live('us', 'standard', null)
        else public.get_public_models_page_payload_live(null, null, null)
      end) with ordinality
    ), ordered as (
      select floor(nullif(payload->>'primary_timestamp', '')::numeric / 86400000) as release_day,
        model.created_at,
        lag(floor(nullif(payload->>'primary_timestamp', '')::numeric / 86400000)) over (order by position) as previous_day,
        lag(model.created_at) over (order by position) as previous_created
      from rows left join public.v2_models model on model.model_slug = payload->>'model_id'
    )
    select count(*) into bad_order from ordered
    where release_day > previous_day
      or (release_day = previous_day and created_at > previous_created);
    if bad_order <> 0 then
      raise exception 'Incorrect catalogue order (scoped=%): % rows', scoped, bad_order;
    end if;
  end loop;
end;
$test$;
rollback;
