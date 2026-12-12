-- Within a UTC release day, show the most recently added catalogue model first.
create or replace function public.get_public_models_page_payload_live(
  p_region text default null,
  p_service_tier text default null,
  p_organisation_id text default null
)
returns jsonb
language sql
stable
set search_path = public
set work_mem = '16MB'
as $function$
  select case when p_region is null and p_service_tier is null then (
    select coalesce(jsonb_agg(
      payload || jsonb_build_object('organisation_colour',
        coalesce(nullif(lab.colour, ''), nullif(lab.metadata->>'colour', '')),
        'license', nullif(btrim(model.license), ''))
      order by floor(nullif(payload->>'primary_timestamp', '')::numeric / 86400000) desc nulls last,
        model.created_at desc nulls last, position
    ), '[]'::jsonb)
    from public.get_public_models_page_rows() with ordinality as rows(payload, position)
    left join public.v2_models model on model.model_slug = payload->>'model_id'
    left join public.v2_labs lab on lab.lab_slug = payload->>'organisation_id'
    where p_organisation_id is null or payload->>'organisation_id' = p_organisation_id
  ) else (
    select coalesce(jsonb_agg(
      payload || jsonb_build_object('organisation_colour',
        coalesce(nullif(lab.colour, ''), nullif(lab.metadata->>'colour', '')),
        'license', nullif(btrim(model.license), ''))
      order by floor(nullif(payload->>'primary_timestamp', '')::numeric / 86400000) desc nulls last,
        model.created_at desc nulls last, position
    ), '[]'::jsonb)
    from public.get_v2_public_models_page_rows(p_region, p_service_tier)
      with ordinality as rows(payload, position)
    left join public.v2_models model on model.model_slug = payload->>'model_id'
    left join public.v2_labs lab on lab.lab_slug = payload->>'organisation_id'
    where p_organisation_id is null or payload->>'organisation_id' = p_organisation_id
  ) end;
$function$;

-- A snapshot built by the previous function has the old ordering.
update private.public_models_page_snapshot set valid_until = least(valid_until, now());
