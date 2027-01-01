-- One catalogue model per Artificial Analysis or Epoch AI source ID.
-- A new model staged by copying a sibling's metadata also copied its benchmark IDs (Muse Spark 1.4 took Muse Spark
-- 1.3's), and the benchmark syncs then failed for a day. A null ID, which opts a model out of a source, stays allowed
-- on any number of models. Both indexes fail to build if two models already share an ID; none did when this was written.

CREATE UNIQUE INDEX v2_models_artificial_analysis_id_idx ON public.v2_models USING btree ((((metadata -> 'external_ids'::text) ->> 'artificial_analysis'::text)))
  WHERE (((metadata -> 'external_ids'::text) ->> 'artificial_analysis'::text) IS NOT NULL);

CREATE UNIQUE INDEX v2_models_epoch_ai_id_idx ON public.v2_models USING btree ((((metadata -> 'external_ids'::text) ->> 'epoch_ai'::text)))
  WHERE (((metadata -> 'external_ids'::text) ->> 'epoch_ai'::text) IS NOT NULL);
