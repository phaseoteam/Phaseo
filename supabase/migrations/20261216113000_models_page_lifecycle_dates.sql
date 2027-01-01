-- Keep the compact models-page payload's lifecycle dates aligned with model cards.
-- Serialize snapshot invalidation with any in-flight refresh before replacing the RPC.
select pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtext('refresh_public_models_page_snapshot'));

CREATE OR REPLACE FUNCTION public.get_public_models_page_payload_live (
  p_region          text DEFAULT NULL::text,
  p_service_tier    text DEFAULT NULL::text,
  p_organisation_id text DEFAULT NULL::text
)
  RETURNS jsonb
  LANGUAGE sql
  STABLE
  SET search_path TO 'public'
  SET work_mem TO '16MB'
  AS $function$
  select case when p_region is null and p_service_tier is null then (
    select coalesce(
      jsonb_agg(
        payload || jsonb_build_object('organisation_colour',
          coalesce(nullif(lab.colour, ''), nullif(lab.metadata->>'colour', '')),
          'license', nullif(btrim(model.license), ''),
          'release_date', model.released_at,
          'announcement_date', model.announced_at)
        order by floor(nullif(payload->>'primary_timestamp', '')::numeric / 86400000) desc nulls last,
          model.created_at desc nulls last, position
      ), '[]'::jsonb
    )
    from public.get_public_models_page_rows() with ordinality as rows(payload, position)
    left join public.v2_models model on model.model_slug = payload->>'model_id'
    left join public.v2_labs lab on lab.lab_slug = payload->>'organisation_id'
    where p_organisation_id is null or payload->>'organisation_id' = p_organisation_id
  ) else (
    select coalesce(
      jsonb_agg(
        payload || jsonb_build_object('organisation_colour',
          coalesce(nullif(lab.colour, ''), nullif(lab.metadata->>'colour', '')),
          'license', nullif(btrim(model.license), ''),
          'release_date', model.released_at,
          'announcement_date', model.announced_at)
        order by floor(nullif(payload->>'primary_timestamp', '')::numeric / 86400000) desc nulls last,
          model.created_at desc nulls last, position
      ), '[]'::jsonb
    )
    from public.get_v2_public_models_page_rows(p_region, p_service_tier)
      with ordinality as rows(payload, position)
    left join public.v2_models model on model.model_slug = payload->>'model_id'
    left join public.v2_labs lab on lab.lab_slug = payload->>'organisation_id'
    where p_organisation_id is null or payload->>'organisation_id' = p_organisation_id
  ) end;
$function$;

-- Existing snapshot contents predate these fields; force the RPC to rebuild them.
update private.public_models_page_snapshot set valid_until = least(valid_until, now());
