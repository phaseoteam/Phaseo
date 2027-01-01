-- Temporary measurement: response bytes our Workers receive from Supabase, per route and
-- table or RPC, to find what drives billed egress.

CREATE TABLE "private"."supabase_egress_meter" (
  "bucket" timestamp with time zone NOT NULL,
  "worker" text                     NOT NULL,
  "route"  text                     NOT NULL,
  "target" text                     NOT NULL,
  "method" text                     NOT NULL,
  "calls"  bigint                   NOT NULL DEFAULT 0,
  "bytes"  bigint                   NOT NULL DEFAULT 0,
  CONSTRAINT "supabase_egress_meter_pkey" PRIMARY KEY (bucket, worker, route, target, method)
);

ALTER TABLE "private"."supabase_egress_meter"
  ENABLE ROW LEVEL SECURITY;

COMMENT ON TABLE "private"."supabase_egress_meter" IS 'Response bytes our Workers received from Supabase REST/Auth, per 10-minute bucket, Worker, incoming route and table or RPC. Measured in the Worker as the body streams through (after decompression), to find what drives billed egress. Written by public.record_supabase_egress.';

CREATE OR REPLACE FUNCTION public.record_supabase_egress (
  p_worker text,
  p_rows   jsonb
)
  RETURNS void
  LANGUAGE sql
  SECURITY DEFINER
  SET search_path TO ''
  AS $function$
  -- Adds one Worker isolate's totals since its last flush to the current 10-minute bucket.
  insert into private.supabase_egress_meter as meter (bucket, worker, route, target, method, calls, bytes)
  select date_bin('10 minutes', now(), timestamptz '2000-01-01'), left(p_worker, 40),
    left(coalesce(row_value ->> 'route', ''), 200), left(coalesce(row_value ->> 'target', ''), 200),
    left(coalesce(row_value ->> 'method', ''), 10),
    sum(greatest(coalesce((row_value ->> 'calls')::bigint, 0), 0)),
    sum(greatest(coalesce((row_value ->> 'bytes')::bigint, 0), 0))
  from jsonb_array_elements(case when jsonb_typeof(p_rows) = 'array' then p_rows else '[]'::jsonb end) as rows(row_value)
  group by 1, 2, 3, 4, 5
  on conflict (bucket, worker, route, target, method) do update
    set calls = meter.calls + excluded.calls, bytes = meter.bytes + excluded.bytes;
$function$;

REVOKE ALL ON FUNCTION "public"."record_supabase_egress"(text, jsonb) FROM PUBLIC, "anon", "authenticated";

REVOKE ALL ON FUNCTION "public"."record_supabase_egress"(text, jsonb) FROM "postgres";

GRANT EXECUTE ON FUNCTION "public"."record_supabase_egress"(text, jsonb) TO "postgres";

GRANT EXECUTE ON FUNCTION "public"."record_supabase_egress"(text, jsonb) TO "service_role";
