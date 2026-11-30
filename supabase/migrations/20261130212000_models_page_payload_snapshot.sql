-- Serve the public models page payload from a snapshot.
-- get_public_models_page_payload took about 1.2 s of database time per call (all JSON building;
-- every lookup is already indexed). Web-api caches it per routing catalogue revision, but that
-- revision moved about 214 times an hour (mostly benchmark syncs, which the page does not read),
-- so most requests rebuilt it. A minute cron now rebuilds the unfiltered payload only when a table
-- the page reads was written, or a price or route effective time passed, and the RPC serves it
-- from the snapshot. Region and tier filters, a missing or expired snapshot, and a snapshot older than
-- the latest write to a page table (checked on every read) build it live.
SET LOCAL check_function_bodies = off;

CREATE TABLE "private"."public_models_page_snapshot" (
  "singleton"       boolean                  NOT NULL DEFAULT true,
  "payload"         jsonb                    NOT NULL,
  "input_signature" text                     NOT NULL,
  "built_at"        timestamp with time zone NOT NULL,
  "valid_until"     timestamp with time zone NOT NULL,
  "build_ms"        integer                  NOT NULL,
  CONSTRAINT "public_models_page_snapshot_pkey" PRIMARY KEY (singleton),
  CONSTRAINT "public_models_page_snapshot_payload_check" CHECK ((jsonb_typeof(payload) = 'array'::text)),
  CONSTRAINT "public_models_page_snapshot_singleton_check" CHECK (singleton)
);

GRANT SELECT ON TABLE "private"."public_models_page_snapshot" TO "service_role";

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
          'license', nullif(btrim(model.license), ''))
        order by nullif(payload->>'primary_timestamp', '')::numeric desc nulls last,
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
          'license', nullif(btrim(model.license), ''))
        order by nullif(payload->>'primary_timestamp', '')::numeric desc nulls last,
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

GRANT EXECUTE ON FUNCTION "public"."get_public_models_page_payload_live"(text, text, text) TO "service_role";

REVOKE ALL ON FUNCTION "public"."get_public_models_page_payload_live"(text, text, text) FROM "postgres";

GRANT EXECUTE ON FUNCTION "public"."get_public_models_page_payload_live"(text, text, text) TO "postgres";

REVOKE ALL ON FUNCTION "public"."get_public_models_page_payload_live"(text, text, text) FROM PUBLIC, "anon", "authenticated";

CREATE OR REPLACE FUNCTION private.public_models_page_input_signature ()
  RETURNS text
  LANGUAGE sql
  STABLE
  SECURITY DEFINER
  SET search_path TO ''
  AS $function$
  -- Cumulative write counters of every table the models page payload reads. Any insert, update
  -- or delete changes them, whether or not the writer touched updated_at; a statistics reset
  -- changes them too, which only costs one extra rebuild. The payload RPC compares them on
  -- every read, so a write is never answered from a snapshot built before it.
  select string_agg(
    stats.relname || ':' || (stats.n_tup_ins + stats.n_tup_upd + stats.n_tup_del)::text,
    ',' order by stats.relname
  )
  from pg_catalog.pg_stat_all_tables stats
  where stats.schemaname = 'public'
    and stats.relname in (
      'v2_labs', 'v2_model_provider_routes', 'v2_models', 'v2_pricing_sku_meters', 'v2_pricing_skus',
      'v2_provider_regions', 'v2_providers', 'v2_route_capabilities', 'v2_route_variants'
    );
$function$;

GRANT EXECUTE ON FUNCTION "private"."public_models_page_input_signature"() TO "service_role";

REVOKE ALL ON FUNCTION "private"."public_models_page_input_signature"() FROM PUBLIC;

REVOKE ALL ON FUNCTION "private"."public_models_page_input_signature"() FROM "postgres";

GRANT EXECUTE ON FUNCTION "private"."public_models_page_input_signature"() TO "postgres";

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

CREATE OR REPLACE FUNCTION public.get_public_models_page_payload (
  p_region          text DEFAULT NULL::text,
  p_service_tier    text DEFAULT NULL::text,
  p_organisation_id text DEFAULT NULL::text
)
  RETURNS jsonb
  LANGUAGE sql
  STABLE
  SET search_path TO 'public'
  AS $function$
  -- The unfiltered payload comes from the snapshot private.refresh_public_models_page_snapshot
  -- keeps current (about 1 s to build); an organisation filter keeps the snapshot's order.
  -- Region and service tier filters, and an expired or missing snapshot, build it live. So does a
  -- snapshot built before the latest write to a table the page reads: callers cache the result
  -- under the catalogue revision that write produced, so it must never be pre-write data.
  select coalesce(
    (
      select case when p_organisation_id is null then snapshot.payload else coalesce((
        select jsonb_agg(item.value order by item.ordinality)
        from jsonb_array_elements(snapshot.payload) with ordinality as item(value, ordinality)
        where item.value->>'organisation_id' = p_organisation_id
      ), '[]'::jsonb) end
      from private.public_models_page_snapshot snapshot
      where p_region is null and p_service_tier is null
        and snapshot.singleton and snapshot.valid_until > now()
        and snapshot.input_signature = private.public_models_page_input_signature()
    ),
    public.get_public_models_page_payload_live(p_region, p_service_tier, p_organisation_id)
  );
$function$;

GRANT EXECUTE ON FUNCTION "public"."get_public_models_page_payload"(text, text, text) TO "service_role";

REVOKE ALL ON FUNCTION "public"."get_public_models_page_payload"(text, text, text) FROM "postgres";

GRANT EXECUTE ON FUNCTION "public"."get_public_models_page_payload"(text, text, text) TO "postgres";

REVOKE ALL ON FUNCTION "public"."get_public_models_page_payload"(text, text, text) FROM PUBLIC, "anon", "authenticated";

select cron.schedule('refresh-public-models-page-snapshot', '* * * * *',
  'set statement_timeout = ''60s''; set lock_timeout = ''5s''; select private.refresh_public_models_page_snapshot();');
