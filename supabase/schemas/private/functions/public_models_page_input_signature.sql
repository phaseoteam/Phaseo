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
