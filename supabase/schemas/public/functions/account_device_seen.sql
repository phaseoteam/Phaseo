CREATE OR REPLACE FUNCTION public.account_device_seen (
  p_user_id uuid,
  p_device_hash text,
  p_ua_family text,
  p_ip_country text,
  p_time_zone text
)
  RETURNS void
  LANGUAGE plpgsql
  SECURITY DEFINER
  SET search_path TO ''
  AS $function$
begin
  -- Called by phaseo.app (service role) at most once a day per browser, and with each purchase.
  -- Keeps the first time a browser was seen; the rest is the latest seen.
  if p_user_id is null or p_device_hash is null or p_device_hash !~ '^[0-9a-f]{64}$' then
    raise exception using errcode = '22023', message = 'invalid_device';
  end if;
  insert into private.account_devices as d (user_id, device_hash, ua_family, ip_country, time_zone)
  values (
    p_user_id,
    p_device_hash,
    left(nullif(p_ua_family, ''), 64),
    case when p_ip_country ~ '^[A-Z][A-Z0-9]$' then p_ip_country end,
    left(nullif(p_time_zone, ''), 64)
  )
  on conflict (user_id, device_hash) do update
    set ua_family = coalesce(excluded.ua_family, d.ua_family),
        ip_country = coalesce(excluded.ip_country, d.ip_country),
        time_zone = coalesce(excluded.time_zone, d.time_zone),
        last_seen_at = now();
end;
$function$;

REVOKE ALL ON FUNCTION "public"."account_device_seen"(uuid, text, text, text, text) FROM PUBLIC, "anon", "authenticated";

REVOKE ALL ON FUNCTION "public"."account_device_seen"(uuid, text, text, text, text) FROM "postgres";

GRANT EXECUTE ON FUNCTION "public"."account_device_seen"(uuid, text, text, text, text) TO "postgres";

GRANT EXECUTE ON FUNCTION "public"."account_device_seen"(uuid, text, text, text, text) TO "service_role";
