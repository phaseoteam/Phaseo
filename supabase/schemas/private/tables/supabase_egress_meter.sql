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
