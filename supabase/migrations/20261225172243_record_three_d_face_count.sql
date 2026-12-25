-- phaseo:allow-destructive-migration reason: Preserve the existing per-request replacement of 3D and video measurements on settlement retries, including custom face counts. No rows are removed when applying this function.
CREATE OR REPLACE FUNCTION public.upsert_gateway_request_into_workspace_usage_rollup (
  p_request_row_id     uuid,
  p_request_created_at timestamp with time zone,
  p_workspace_id       uuid
)
  RETURNS boolean
  LANGUAGE plpgsql
  SECURITY DEFINER
  SET search_path TO ''
  AS $function$
declare
  v_fact record;
  v_seconds numeric;
  v_3d_meters constant text[] := array['text_to_3d','image_to_3d','additional_views','pbr_materials','custom_face_count'];
begin
  select fact.request_event_id, fact.occurred_at, request.endpoint, request.usage, request.cost_nanos, request.pricing_lines
  into v_fact
  from public.gateway_requests request
  join public.v2_request_facts fact
    on fact.gateway_request_id = request.id
    and fact.gateway_request_created_at = request.created_at
    and fact.workspace_id = request.workspace_id
  where request.id = p_request_row_id
    and request.created_at = p_request_created_at
    and request.workspace_id = p_workspace_id
  for update of fact;

  if not found then return false; end if;

  if v_fact.endpoint = '3d.generate' then
    -- The queued event starts at zero. Replace the final measurements under
    -- the fact lock so a retried settlement never adds another charge.
    update public.v2_request_facts
    set cost_nanos = v_fact.cost_nanos
    where request_event_id = v_fact.request_event_id;

    delete from public.v2_request_pricing_lines
    where request_event_id = v_fact.request_event_id and meter_key = any(v_3d_meters);
    insert into public.v2_request_pricing_lines (
      request_event_id, sku_id, sku_meter_id, meter_key, quantity, unit, unit_price_nanos, charged_nanos
    )
    select v_fact.request_event_id, meter.sku_id, meter.sku_meter_id, line->>'dimension',
      (line->>'quantity')::numeric, 'unit', (line->>'unit_price_usd')::numeric * 1000000000,
      (line->>'line_nanos')::bigint
    from jsonb_array_elements(v_fact.pricing_lines) as line
    left join public.v2_pricing_sku_meters meter
      on meter.sku_meter_id::text = line->>'rule_id' and meter.meter_key = line->>'dimension'
    where line->>'dimension' = any(v_3d_meters);

    delete from public.v2_request_usage
    where request_event_id = v_fact.request_event_id and meter_key = any(v_3d_meters);
    insert into public.v2_request_usage (
      request_event_id, sku_meter_id, meter_key, modality, unit, quantity, source, billable, sequence
    )
    select v_fact.request_event_id, case when count(*) = 1 then (array_agg(pricing.sku_meter_id))[1] end, pricing.meter_key,
      '3d', 'unit', (v_fact.usage->>pricing.meter_key)::numeric, 'gateway', true, 0
    from public.v2_request_pricing_lines pricing
    where pricing.request_event_id = v_fact.request_event_id and pricing.meter_key = any(v_3d_meters)
    group by pricing.meter_key;
  end if;

  if v_fact.endpoint = 'video.generation'
    and v_fact.usage->>'output_video_seconds' ~ '^[0-9]+(\.[0-9]+)?$' then
    v_seconds := (v_fact.usage->>'output_video_seconds')::numeric;
    if v_seconds > 0 then
      -- Replace the measurement, never increment it: polling and webhooks can
      -- deliver the same completed job repeatedly, with different old sequences.
      delete from public.v2_request_usage
      where request_event_id = v_fact.request_event_id
        and meter_key in ('output_video_seconds', 'video_seconds');
      insert into public.v2_request_usage (
        request_event_id, meter_key, modality, unit, quantity, source, billable, sequence
      ) values (
        v_fact.request_event_id, 'output_video_seconds', 'video', 'seconds',
        v_seconds, 'gateway', true, 0
      );
    end if;
  end if;

  insert into public.v2_analytics_outbox (
    request_event_id, workspace_id, occurred_at, status, attempt_count,
    available_at, last_error, updated_at
  ) values (
    v_fact.request_event_id, p_workspace_id, v_fact.occurred_at, 'pending', 0,
    now(), null, now()
  ) on conflict (request_event_id) do update set
    status = 'pending', attempt_count = 0, available_at = now(),
    last_error = null, updated_at = now();
  return true;
end;
$function$;

GRANT EXECUTE ON FUNCTION "public"."upsert_gateway_request_into_workspace_usage_rollup"(uuid, timestamp WITH time zone, uuid) TO "service_role";

REVOKE ALL ON FUNCTION "public"."upsert_gateway_request_into_workspace_usage_rollup"(uuid, timestamp WITH time zone, uuid) FROM "postgres";

GRANT EXECUTE ON FUNCTION "public"."upsert_gateway_request_into_workspace_usage_rollup"(uuid, timestamp WITH time zone, uuid) TO "postgres";

REVOKE ALL ON FUNCTION "public"."upsert_gateway_request_into_workspace_usage_rollup"(uuid, timestamp WITH time zone, uuid) FROM PUBLIC, "anon", "authenticated";
