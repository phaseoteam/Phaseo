CREATE OR REPLACE FUNCTION public.purchase_risk_confirm (
  p_assessment_id uuid,
  p_user_id uuid,
  p_session_id uuid,
  p_workspace_id uuid,
  p_amount_cents integer,
  p_method text
)
  RETURNS jsonb
  LANGUAGE plpgsql
  SECURITY DEFINER
  SET search_path TO ''
  AS $function$
declare
  v_row private.purchase_risk_assessments%rowtype;
begin
  -- A retried purchase after "Confirm it's you" (service role). The assessment must be this
  -- person's, from this session, for this workspace and amount, and under 15 minutes old.
  -- Without p_method it is only read. With p_method this call confirms it, once: a confirmation
  -- pays for one purchase, so a second call (or a reused id) gets null and is scored afresh.
  select * into v_row
    from private.purchase_risk_assessments r
    where r.id = p_assessment_id
      and r.user_id = p_user_id
      and r.session_id is not distinct from p_session_id
      and r.workspace_id = p_workspace_id
      and r.amount_cents = p_amount_cents
      and r.created_at > now() - interval '15 minutes'
    for update;
  if not found then
    return null;
  end if;
  if p_method is not null then
    if v_row.outcome <> 'step_up_required' then
      return null;
    end if;
    update private.purchase_risk_assessments
      set outcome = 'verified', verified_at = now(), verified_method = p_method
      where id = v_row.id;
    v_row.outcome := 'verified';
  end if;
  return jsonb_build_object(
    'id', v_row.id,
    'created_at', v_row.created_at,
    'band', v_row.band,
    'score', v_row.score,
    'outcome', v_row.outcome,
    'methods', v_row.context->'methods'
  );
end;
$function$;

REVOKE ALL ON FUNCTION "public"."purchase_risk_confirm"(uuid, uuid, uuid, uuid, integer, text) FROM PUBLIC, "anon", "authenticated";

REVOKE ALL ON FUNCTION "public"."purchase_risk_confirm"(uuid, uuid, uuid, uuid, integer, text) FROM "postgres";

GRANT EXECUTE ON FUNCTION "public"."purchase_risk_confirm"(uuid, uuid, uuid, uuid, integer, text) TO "postgres";

GRANT EXECUTE ON FUNCTION "public"."purchase_risk_confirm"(uuid, uuid, uuid, uuid, integer, text) TO "service_role";
