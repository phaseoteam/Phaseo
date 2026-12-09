CREATE OR REPLACE FUNCTION private.enqueue_authenticator_added_email ()
  RETURNS trigger
  LANGUAGE plpgsql
  SECURITY DEFINER
  SET search_path TO ''
  AS $function$
begin
  -- Emails the person when an authenticator app is verified on their account (once per factor).
  -- A new one can't confirm "Confirm it's you" for its first day; this email is their chance to
  -- notice one they didn't add. Never blocks the sign-in change itself.
  if new.factor_type::text <> 'totp' or new.status::text <> 'verified' then
    return new;
  end if;
  if tg_op = 'UPDATE' and old.status::text = 'verified' then
    return new;
  end if;
  begin
    insert into public.email_outbox (kind, template, to_email, user_id, payload, dedupe_key)
    select 'security_authenticator_added', 'security_authenticator_added', u.email, u.id,
      jsonb_build_object('factor_name', nullif(trim(coalesce(new.friendly_name, '')), ''), 'added_at', now()),
      'authenticator_added:' || new.id::text
    from auth.users u
    where u.id = new.user_id and nullif(trim(u.email), '') is not null
    on conflict (dedupe_key) do nothing;
  exception when others then
    raise warning '[authenticator-added-email] not queued: %', sqlerrm;
  end;
  return new;
end;
$function$;

REVOKE ALL ON FUNCTION "private"."enqueue_authenticator_added_email"() FROM PUBLIC, "anon", "authenticated";

REVOKE ALL ON FUNCTION "private"."enqueue_authenticator_added_email"() FROM "postgres";

GRANT EXECUTE ON FUNCTION "private"."enqueue_authenticator_added_email"() TO "postgres";

GRANT EXECUTE ON FUNCTION "private"."enqueue_authenticator_added_email"() TO "service_role";
