CREATE TABLE "private"."key_resumes" (
  "key_id"     uuid                     NOT NULL,
  "resumed_at" timestamp with time zone NOT NULL DEFAULT now(),
  CONSTRAINT "key_resumes_pkey" PRIMARY KEY (key_id),
  CONSTRAINT "key_resumes_key_id_fkey" FOREIGN KEY (key_id) REFERENCES public.keys(id) ON DELETE CASCADE
);

ALTER TABLE "private"."key_resumes"
  ENABLE ROW LEVEL SECURITY;

COMMENT ON TABLE "private"."key_resumes" IS 'When each API key was last turned back on (paused to active), written by a trigger on public.keys in the same statement. Spike protection gives a key turned back on in the last 24 hours alerts only (public.sweep_key_spikes).';
