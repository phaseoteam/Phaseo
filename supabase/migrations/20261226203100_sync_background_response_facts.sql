-- phaseo:allow-destructive-migration reason: Replace stale usage meters and pricing lines for the single finalized request on retry. Installing these functions deletes no rows.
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

  if v_fact.endpoint = 'responses' and v_fact.usage @> '{"background_response":true}'::jsonb
    and v_fact.usage ? 'background_status' then
    update public.v2_request_facts
    set cost_nanos = v_fact.cost_nanos
    where request_event_id = v_fact.request_event_id and cost_nanos is distinct from v_fact.cost_nanos;

    -- Match buildV2RequestUsageMeters. Aggregate token counts already include
    -- cache and reasoning, so never add breakdowns to the aggregate meters.
    with measurements as (
      select m.*
      from public.gateway_requests request
      cross join lateral (values
        ('input_tokens', 'text', 'tokens', request.usage_input_tokens, 0),
        ('output_tokens', 'text', 'tokens', request.usage_output_tokens, 1),
        ('reasoning_tokens', 'text', 'tokens', request.usage_reasoning_tokens, 2),
        ('input_text_tokens', 'text', 'tokens', request.usage_input_text_tokens, 3),
        ('output_text_tokens', 'text', 'tokens', request.usage_output_text_tokens, 4),
        ('input_image_tokens', 'image', 'tokens', request.usage_input_image_tokens, 5),
        ('output_image_tokens', 'image', 'tokens', request.usage_output_image_tokens, 6),
        ('input_audio_tokens', 'audio', 'tokens', request.usage_input_audio_tokens, 7),
        ('output_audio_tokens', 'audio', 'tokens', request.usage_output_audio_tokens, 8),
        ('input_video_tokens', 'video', 'tokens', request.usage_input_video_tokens, 9),
        ('output_video_tokens', 'video', 'tokens', request.usage_output_video_tokens, 10),
        ('input_images', 'image', 'images', request.usage_image_inputs, 11),
        ('output_images', 'image', 'images', request.usage_image_outputs, 12),
        ('input_audio', 'audio', 'audio', request.usage_audio_inputs, 13),
        ('output_audio', 'audio', 'audio', request.usage_audio_outputs, 14),
        ('input_video', 'video', 'video', request.usage_video_inputs, 15),
        ('output_video', 'video', 'video', request.usage_video_outputs, 16),
        ('cached_input_tokens', 'text', 'tokens', request.usage_cached_read_tokens, 17),
        ('cache_write_tokens', 'text', 'tokens', request.usage_cached_write_tokens, 18),
        ('cached_read_text_tokens', 'text', 'tokens', request.usage_cached_read_text_tokens, 19),
        ('cached_write_text_tokens', 'text', 'tokens', request.usage_cached_write_text_tokens, 20),
        ('cached_write_text_tokens_5m', 'text', 'tokens', request.usage_cached_write_text_tokens_5m, 21),
        ('cached_write_text_tokens_1h', 'text', 'tokens', request.usage_cached_write_text_tokens_1h, 22),
        ('cached_read_image_tokens', 'image', 'tokens', request.usage_cached_read_image_tokens, 23),
        ('cached_write_image_tokens', 'image', 'tokens', request.usage_cached_write_image_tokens, 24),
        ('cached_read_audio_tokens', 'audio', 'tokens', request.usage_cached_read_audio_tokens, 25),
        ('cached_write_audio_tokens', 'audio', 'tokens', request.usage_cached_write_audio_tokens, 26),
        ('cached_read_video_tokens', 'video', 'tokens', request.usage_cached_read_video_tokens, 27),
        ('cached_write_video_tokens', 'video', 'tokens', request.usage_cached_write_video_tokens, 28),
        ('image_megapixels', 'image', 'megapixels', request.usage_image_megapixels, 29),
        ('audio_seconds', 'audio', 'seconds', request.usage_audio_seconds, 30),
        ('output_video_seconds', 'video', 'seconds', request.usage_video_seconds, 31),
        ('video_pixel_seconds', 'video', 'pixel_seconds', request.usage_video_pixel_seconds, 32),
        ('input_characters', 'text', 'characters', request.usage_input_characters, 33),
        ('output_characters', 'text', 'characters', request.usage_output_characters, 34)
      ) m(key, modality, unit, quantity, seq)
      where request.id = p_request_row_id and request.created_at = p_request_created_at
        and request.workspace_id = p_workspace_id
    ), removed as (
      delete from public.v2_request_usage
      where request_event_id = v_fact.request_event_id and meter_key in (select key from measurements)
      returning meter_key
    )
    insert into public.v2_request_usage (
      request_event_id, meter_key, modality, unit, quantity, source, billable, sequence
    )
    select v_fact.request_event_id, m.key, m.modality, m.unit, m.quantity, 'gateway', true, m.seq
    from measurements m cross join (select count(*) from removed) cleared
    where m.quantity > 0;

    delete from public.v2_request_pricing_lines where request_event_id = v_fact.request_event_id;
    insert into public.v2_request_pricing_lines (
      request_event_id, sku_id, sku_meter_id, meter_key, quantity, unit, unit_price_nanos, charged_nanos
    )
    select v_fact.request_event_id, meter.sku_id, meter.sku_meter_id, lower(line->>'dimension'),
      (line->>'quantity')::numeric, lower(coalesce(nullif(line->>'unit', ''), line->>'dimension')),
      greatest(0, (line->>'unit_price_usd')::numeric * 1000000000), greatest(0, (line->>'line_nanos')::bigint)
    from jsonb_array_elements(v_fact.pricing_lines) as line
    left join public.v2_pricing_sku_meters meter
      on meter.sku_meter_id::text = line->>'rule_id' and meter.meter_key = lower(line->>'dimension')
    where nullif(line->>'dimension', '') is not null and (line->>'quantity')::numeric >= 0;
  end if;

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

do $migration$
declare
  definition text := pg_get_functiondef('public.ingest_v2_gateway_request(jsonb)'::regprocedure);
  anchor constant text := '  delete from public.v2_request_usage usage';
begin
  if strpos(definition, anchor) = 0 then raise exception 'Unexpected gateway ingest definition'; end if;
  execute replace(definition, anchor, $patch$  -- A delayed submission or replay must not replace final usage with queued zeros.
  -- The fact upsert above holds the same row lock as finalization.
  if p_event->>'endpoint' = 'responses' then
    perform public.upsert_gateway_request_into_workspace_usage_rollup(
      request.id, request.created_at, request.workspace_id
    )
    from public.v2_request_facts fact
    join public.gateway_requests request on request.id = fact.gateway_request_id
      and request.created_at = fact.gateway_request_created_at and request.workspace_id = fact.workspace_id
    where fact.request_event_id = v_request_event_id and request.endpoint = 'responses'
      and request.usage @> '{"background_response":true}'::jsonb and request.usage ? 'background_status';
    if found then return v_request_event_id; end if;
  end if;

$patch$ || anchor);
end;
$migration$;
