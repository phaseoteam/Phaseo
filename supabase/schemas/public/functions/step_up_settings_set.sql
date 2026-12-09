CREATE OR REPLACE FUNCTION public.step_up_settings_set (
  p_user_id uuid,
  p_actions text[]
)
  RETURNS text[]
  LANGUAGE plpgsql
  SECURITY DEFINER
  SET search_path TO ''
  AS $function$
declare
  v_actions text[];
begin
  -- Saves the actions a person wants to "Confirm it's you" before (service role).
  select coalesce(array_agg(distinct a order by a), '{}') into v_actions from unnest(coalesce(p_actions, '{}')) as a;
  insert into private.step_up_preferences (user_id, actions, updated_at)
  values (p_user_id, v_actions, now())
  on conflict (user_id) do update set actions = excluded.actions, updated_at = excluded.updated_at;
  return v_actions;
end;
$function$;

REVOKE ALL ON FUNCTION "public"."step_up_settings_set"(uuid, text[]) FROM PUBLIC, "anon", "authenticated";

REVOKE ALL ON FUNCTION "public"."step_up_settings_set"(uuid, text[]) FROM "postgres";

GRANT EXECUTE ON FUNCTION "public"."step_up_settings_set"(uuid, text[]) TO "postgres";

GRANT EXECUTE ON FUNCTION "public"."step_up_settings_set"(uuid, text[]) TO "service_role";
