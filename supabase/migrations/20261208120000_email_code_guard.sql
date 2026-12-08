-- Guess limits for sign-up confirmation codes.
-- The phaseo.app "Check your email" step checks 6-digit codes with Supabase Auth from the web
-- app's servers, so Auth's per-IP limit on code checks does not apply per visitor. This adds
-- our own: 5 tries per code sent and 20 per address per UTC day, each reserved before the check.

CREATE TABLE "private"."email_code_attempts" (
  "email"         text                     NOT NULL,
  "code_failures" integer                  NOT NULL DEFAULT 0,
  "day_start"     date                     NOT NULL DEFAULT (now() AT TIME ZONE 'utc')::date,
  "day_failures"  integer                  NOT NULL DEFAULT 0,
  "updated_at"    timestamp with time zone NOT NULL DEFAULT now(),
  CONSTRAINT "email_code_attempts_email_format" CHECK (((email = lower(email)) AND (char_length(email) <= 320) AND ("position"(email, '@'::text) > 1))),
  CONSTRAINT "email_code_attempts_pkey" PRIMARY KEY (email)
);

ALTER TABLE "private"."email_code_attempts"
  ENABLE ROW LEVEL SECURITY;

COMMENT ON TABLE "private"."email_code_attempts" IS 'Tries at sign-up confirmation codes per address (public.email_code_guard), counted before each check: at most 5 per code sent and 20 per UTC day. Supabase Auth only limits code checks per IP, and the web app checks codes from its own servers. Counts go back to zero once the address is confirmed.';

CREATE OR REPLACE FUNCTION public.email_code_guard (
  p_email text,
  p_event text
)
  RETURNS text
  LANGUAGE plpgsql
  SECURITY DEFINER
  SET search_path TO ''
  AS $function$
declare
  v_email text := lower(trim(coalesce(p_email, '')));
  v_today date := (now() at time zone 'utc')::date;
  v_code_failures integer := 0;
  v_day_failures integer := 0;
  v_per_code constant integer := 5;
  v_per_day constant integer := 20;
begin
  -- Called by the phaseo.app "Check your email" step (service role) around each check of a
  -- sign-up confirmation code. Returns 'ok', 'too_many' (this code: send a new one) or
  -- 'daily_limit' (this address: try again tomorrow).
  --   attempt - reserve one try before checking a code: counted up front in a single
  --             statement, so concurrent checks queue on the row and can't pass the limits
  --             together. 'ok' means this try may go ahead; otherwise nothing is counted.
  --   check   - is a try left? (read only; used before sending a new code)
  --   reset   - a new code was sent (the per-code count restarts; the daily count stays)
  --   success - the address is confirmed (its counts go back to zero)
  if v_email = '' or position('@' in v_email) < 2 or char_length(v_email) > 320 then
    raise exception using errcode = '22023', message = 'invalid_email';
  end if;

  if p_event = 'success' then
    update private.email_code_attempts
      set code_failures = 0, day_failures = 0, updated_at = now()
      where email = v_email;
    return 'ok';
  elsif p_event = 'attempt' then
    insert into private.email_code_attempts as a (email, code_failures, day_start, day_failures, updated_at)
    values (v_email, 1, v_today, 1, now())
    on conflict (email) do update
      set code_failures = a.code_failures + 1,
          day_failures = case when a.day_start = v_today then a.day_failures + 1 else 1 end,
          day_start = v_today,
          updated_at = now()
      where a.code_failures < v_per_code
        and (case when a.day_start = v_today then a.day_failures else 0 end) < v_per_day
    returning a.code_failures into v_code_failures;
    if found then
      return 'ok';
    end if;
    -- Out of tries: report which limit, without counting anything.
    select a.code_failures, case when a.day_start = v_today then a.day_failures else 0 end
      into v_code_failures, v_day_failures
      from private.email_code_attempts a
      where a.email = v_email;
  elsif p_event = 'reset' then
    update private.email_code_attempts a
      set code_failures = 0,
          day_failures = case when a.day_start = v_today then a.day_failures else 0 end,
          day_start = v_today,
          updated_at = now()
      where a.email = v_email
    returning a.code_failures, a.day_failures into v_code_failures, v_day_failures;
  elsif p_event = 'check' then
    select a.code_failures, case when a.day_start = v_today then a.day_failures else 0 end
      into v_code_failures, v_day_failures
      from private.email_code_attempts a
      where a.email = v_email;
  else
    raise exception using errcode = '22023', message = 'invalid_event';
  end if;

  if coalesce(v_day_failures, 0) >= v_per_day then
    return 'daily_limit';
  elsif coalesce(v_code_failures, 0) >= v_per_code then
    return 'too_many';
  end if;
  return 'ok';
end;
$function$;

REVOKE ALL ON FUNCTION "public"."email_code_guard"(text, text) FROM PUBLIC, "anon", "authenticated";

REVOKE ALL ON FUNCTION "public"."email_code_guard"(text, text) FROM "postgres";

GRANT EXECUTE ON FUNCTION "public"."email_code_guard"(text, text) TO "postgres";

GRANT EXECUTE ON FUNCTION "public"."email_code_guard"(text, text) TO "service_role";
