CREATE OR REPLACE FUNCTION private.refresh_public_models_page_snapshot (
  p_force boolean DEFAULT false
)
  RETURNS boolean
  LANGUAGE plpgsql
  SECURITY DEFINER
  SET search_path TO ''
  AS $function$
declare
  v_signature text;
  v_snapshot private.public_models_page_snapshot%rowtype;
  v_started timestamp with time zone;
  v_payload jsonb;
  v_valid_until timestamp with time zone;
begin
  -- One builder at a time; a run that finds another in progress skips.
  if not pg_catalog.pg_try_advisory_xact_lock(pg_catalog.hashtext('refresh_public_models_page_snapshot')) then
    return false;
  end if;

  v_signature := private.public_models_page_input_signature();
  select * into v_snapshot from private.public_models_page_snapshot where singleton;
  if not p_force and found
    and v_snapshot.input_signature = v_signature
    and v_snapshot.valid_until > now() + interval '1 minute' then
    return false;
  end if;

  v_started := pg_catalog.clock_timestamp();
  v_payload := public.get_public_models_page_payload_live(null, null, null);

  -- Prices and routes switch on and off at their effective times without a write, so the
  -- snapshot expires at the next such time, and after 15 minutes at most.
  select least(now() + interval '15 minutes', min(boundary.at)) into v_valid_until
  from (
    select sku.effective_from as at from public.v2_pricing_skus sku where sku.effective_from > now()
    union all
    select sku.effective_to from public.v2_pricing_skus sku where sku.effective_to > now()
    union all
    select route.effective_from from public.v2_model_provider_routes route where route.effective_from > now()
    union all
    select route.effective_to from public.v2_model_provider_routes route where route.effective_to > now()
  ) boundary;

  insert into private.public_models_page_snapshot as snapshot
    (singleton, payload, input_signature, built_at, valid_until, build_ms)
  values (
    true, v_payload, v_signature, now(), v_valid_until,
    (extract(epoch from pg_catalog.clock_timestamp() - v_started) * 1000)::integer
  )
  on conflict (singleton) do update
  set payload = excluded.payload,
      input_signature = excluded.input_signature,
      built_at = excluded.built_at,
      valid_until = excluded.valid_until,
      build_ms = excluded.build_ms;
  return true;
end;
$function$;

REVOKE ALL ON FUNCTION "private"."refresh_public_models_page_snapshot"(boolean) FROM PUBLIC;

REVOKE ALL ON FUNCTION "private"."refresh_public_models_page_snapshot"(boolean) FROM "postgres";

GRANT EXECUTE ON FUNCTION "private"."refresh_public_models_page_snapshot"(boolean) TO "postgres";
