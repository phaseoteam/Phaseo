# Benchmark source IDs

Model mappings live in `v2_models.metadata.external_ids` in Supabase:

```json
{
  "external_ids": {
    "artificial_analysis": "042e8a37-fcd0-40f4-8f41-99215fb68eda",
    "epoch_ai": "Claude Sonnet 5.5"
  }
}
```

AA uses a UUID from its API/matching report. Epoch uses the exact `Model` value from [eci_scores.csv](https://epoch.ai/data/eci_scores.csv), including any date or configuration suffix. The example illustrates the shape; verify both source identities before assigning them to a canonical model.

An ID overrides automatic name matching. An absent key allows automatic matching; JSON `null` disables updates for that source while retaining existing scores. Empty strings are invalid. Preserve other metadata and external IDs when editing.

Attach an AA ID without replacing the rest of a model's metadata:

```sql
update public.v2_models
set metadata = coalesce(metadata, '{}'::jsonb) ||
    jsonb_build_object(
      'external_ids',
      coalesce(metadata->'external_ids', '{}'::jsonb) ||
      jsonb_build_object('artificial_analysis', '092a3b0e-c5c8-45dc-bf1b-53673c8ff352')
    ),
    updated_at = now()
where model_slug = 'openai/gpt-6.1-sol';
```

Use `epoch_ai` in the same update for an Epoch mapping. Read back the row, then run a dry import to confirm it matches the intended source:

```sh
pnpm data:sync-artificial-analysis --report=artificial-analysis-report.json
pnpm data:sync-epoch-eci --report=epoch-eci-report.json
```

One source ID belongs to one model. Unique indexes on `v2_models` (`v2_models_artificial_analysis_id_idx` and `v2_models_epoch_ai_id_idx`) reject a second model with the same ID, though any number can be `null`. When staging a new model, leave both IDs out until the real ones exist: copying a sibling's metadata also copies its IDs.

Both importers reject malformed mappings before writing results. If two models do share an ID anyway (the database check was added later, or an AA reasoning family overlaps), the importers skip those models and keep their earlier scores instead of failing the run. The run logs a warning (a GitHub annotation on Actions), and the report lists the clash under `conflicts`. Give each model its own ID or set one to `null`.

A sync that fails twice in a row opens a `benchmark-sync` issue, through `.github/workflows/benchmark-sync-alert.yml`, and the first success closes it. A site that stops updating therefore shows up as an issue, not only a red run.

Both sources drop models over time, so a mapping to a source that is no longer listed (an Epoch CSV row, or an AA model ID) only skips that model: it keeps its scores, the run logs a warning, and the report lists it under `missingMappings`. Set that mapping to `null` or a current ID. If more than half of a source's mappings are missing at once, the importer assumes the source format changed and writes nothing. The count is of live mappings only: non-null, and leaving out models already skipped for a duplicate ID or an overlapping AA reasoning family. So two missing IDs among five pins, two of them conflicted, is 2 of 3 and stops the run. The AA public snapshot (`scrape-artificial-analysis-public.ts`) is stricter: it keeps no earlier data per model, so any missing mapping stops its publication until the mapping is fixed, while the benchmark sync carries on as long as at most half of its live mappings are missing. AA expands an anchor ID to its reasoning family. Epoch attaches the exact mapped CSV row and excludes that model from fallback matching to other configurations. Unmatched and disabled models retain their previous scores and provenance.

After reviewing the report, add `--write` to publish scores immediately, or let the next scheduled run import them. Public caches expire under their normal TTLs. No schema migration or per-model code PR is required.
