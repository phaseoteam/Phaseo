CREATE OR REPLACE FUNCTION public.claim_anthropic_user_profile_provisioning (
  p_workspace_id uuid,
  p_stale_after  interval DEFAULT '00:10:00'::interval,
  p_max_attempts integer  DEFAULT 5
)
  RETURNS boolean
  LANGUAGE plpgsql
  SECURITY DEFINER
  SET search_path TO ''
  AS $function$
-- Claims the right to create this workspace's Anthropic user profile. Creating one is not idempotent
-- on Anthropic's side, so only the caller that gets true may call POST /v1/user_profiles. A claim
-- that has not produced a profile within p_stale_after (crashed isolate, failed call) can be taken
-- again, up to p_max_attempts in total.
declare
  v_claimed boolean;
begin
  insert into public.workspace_anthropic_user_profiles as p (workspace_id, status, attempts, claimed_at)
  values (p_workspace_id, 'pending', 1, now())
  on conflict (workspace_id) do update
    set status = 'pending', attempts = p.attempts + 1, claimed_at = now()
    where p.profile_id is null
      and p.attempts < p_max_attempts
      and (p.claimed_at is null or p.claimed_at < now() - p_stale_after)
  returning true into v_claimed;
  return coalesce(v_claimed, false);
end;
$function$;

COMMENT ON FUNCTION "public"."claim_anthropic_user_profile_provisioning"(uuid, interval, integer) IS 'Returns true when the caller may create the workspace''s Anthropic user profile: no profile is stored, no fresh claim is held and attempts remain. Service role only.';

REVOKE ALL ON FUNCTION "public"."claim_anthropic_user_profile_provisioning"(uuid, interval, integer) FROM PUBLIC;

REVOKE ALL ON FUNCTION "public"."claim_anthropic_user_profile_provisioning"(uuid, interval, integer) FROM "postgres";

GRANT EXECUTE ON FUNCTION "public"."claim_anthropic_user_profile_provisioning"(uuid, interval, integer) TO "postgres";

GRANT EXECUTE ON FUNCTION "public"."claim_anthropic_user_profile_provisioning"(uuid, interval, integer) TO "service_role";

REVOKE ALL ON FUNCTION "public"."claim_anthropic_user_profile_provisioning"(uuid, interval, integer) FROM "anon", "authenticated";
