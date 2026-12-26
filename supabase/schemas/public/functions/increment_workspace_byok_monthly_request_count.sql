CREATE OR REPLACE FUNCTION public.increment_workspace_byok_monthly_request_count (
  p_workspace_id uuid,
  p_now          timestamp with time zone DEFAULT now()
)
  RETURNS TABLE (
    month_start   timestamp with time zone,
    request_count bigint
  )
  LANGUAGE sql
  SECURITY DEFINER
  SET search_path TO 'public', 'pg_temp'
  AS $function$
  SELECT * FROM public.increment_workspace_byok_monthly_request_count_by(p_workspace_id, p_now, 1);
$function$;

GRANT EXECUTE ON FUNCTION "public"."increment_workspace_byok_monthly_request_count"(uuid, timestamp WITH time zone) TO "service_role";

COMMENT ON FUNCTION "public"."increment_workspace_byok_monthly_request_count"(uuid, timestamp with time zone) IS 'Atomically increments BYOK request count for workspace/month (UTC month boundary) and returns updated count.';

REVOKE ALL ON FUNCTION "public"."increment_workspace_byok_monthly_request_count"(uuid, timestamp WITH time zone) FROM "postgres";

GRANT EXECUTE ON FUNCTION "public"."increment_workspace_byok_monthly_request_count"(uuid, timestamp WITH time zone) TO "postgres";

REVOKE ALL ON FUNCTION "public"."increment_workspace_byok_monthly_request_count"(uuid, timestamp WITH time zone) FROM PUBLIC, "anon", "authenticated";
