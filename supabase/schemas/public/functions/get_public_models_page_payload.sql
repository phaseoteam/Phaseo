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
