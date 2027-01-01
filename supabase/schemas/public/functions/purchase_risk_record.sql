CREATE OR REPLACE FUNCTION public.purchase_risk_record (
  p_user_id uuid,
  p_workspace_id uuid,
  p_session_id uuid,
  p_flow text,
  p_amount_cents integer,
  p_score integer,
  p_band text,
  p_signals jsonb,
  p_context jsonb,
  p_outcome text
)
  RETURNS uuid
  LANGUAGE sql
  SECURITY DEFINER
  SET search_path TO ''
  AS $function$
  -- Logs a purchase risk assessment from phaseo.app (service role); returns its id.
  insert into private.purchase_risk_assessments
    (user_id, workspace_id, session_id, flow, amount_cents, score, band, signals, context, outcome)
  values
    (p_user_id, p_workspace_id, p_session_id, p_flow, p_amount_cents, p_score, p_band,
     coalesce(p_signals, '[]'::jsonb), coalesce(p_context, '{}'::jsonb), p_outcome)
  returning id;
$function$;

REVOKE ALL ON FUNCTION "public"."purchase_risk_record"(uuid, uuid, uuid, text, integer, integer, text, jsonb, jsonb, text) FROM PUBLIC, "anon", "authenticated";

REVOKE ALL ON FUNCTION "public"."purchase_risk_record"(uuid, uuid, uuid, text, integer, integer, text, jsonb, jsonb, text) FROM "postgres";

GRANT EXECUTE ON FUNCTION "public"."purchase_risk_record"(uuid, uuid, uuid, text, integer, integer, text, jsonb, jsonb, text) TO "postgres";

GRANT EXECUTE ON FUNCTION "public"."purchase_risk_record"(uuid, uuid, uuid, text, integer, integer, text, jsonb, jsonb, text) TO "service_role";
