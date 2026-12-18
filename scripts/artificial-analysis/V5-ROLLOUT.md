# Intelligence Index v5 rollout

## December 2026 update

Reviewed the official sources below on 18 December 2026 at 15:39 UTC.
The API and methodology both report **v5.1**. Keep the v5 IDs and record the
full version on each result. Use AA's published composite (higher is better)
and evaluation cost in USD (lower is better). Do not recompute the composite.

The nine evaluations span four equally weighted categories.

- Knowledge Work includes AA-Briefcase v1.1, AutomationBench-AA 1.5 and GDP.pdf v1.1.
- Coding includes Terminal-Bench 4.1 and FrontierCode-AA 2.0.
- Science includes FrontierPhysics and Terminal-Bench-Science 0.1.
- General includes AA-Omniscience v1.1 and HLE-Diamond.

Since v5.0.2, FrontierPhysics replaces CritPt v2 (Hard Subset) at 10%.
AutomationBench-AA runs each task three times. GDP.pdf uses agents for
generation and grading.

The API documents Coding and Agentic as permanently null. Retain their
empty metadata for the four-board publication contract. The explorer only
offers populated metrics. Historical scores remain available. The six
Capability Indexes have separate versions and incomplete coverage. Keep
them out of Intelligence Index rankings and snapshot version checks.

Sources: [methodology](https://artificialanalysis.ai/methodology/intelligence-benchmarking),
[API documentation](https://artificialanalysis.ai/data-api/docs).

## Existing support

v4 keeps updating from scheduled syncs until v5 is published, then freezes on
its last publication. The database enforces this: both publishers refuse a
lower major or methodology once a higher one exists, v5 publication retires
only v5 and unversioned rows, and snapshot rows cannot be deleted. The SQL
contract tests check that v4 scores, coverage and rich data are unchanged by
v5 publication. Do not pin snapshot IDs in application code.

The single AA page defaults to the highest atomically published scored major,
so validated v5 core publication promotes v5 without hiding v4. Version links
above the dashboard pin older majors with `?version=N` and keep the selected
metric. Rich data is fetched for the selected major and only displayed
alongside core results with matching full methodology.

- The API importer accepts major versions 4 and 5. It generates the four
  `aa-*-v5` benchmark IDs and their metadata at publication; do not pre-seed
  scores or reuse v4 IDs. Existing v4 results remain separate.
- API pages must all have the same version. The documentation's full methodology
  version must match the API major/minor before any write.
- The rich snapshot stores its own methodology version and retains raw fields.
  New evaluation slugs are preserved in the evaluation list. New standalone
  fields require explicit extractor and display mappings before they appear.
- Both importers run independently in the scheduled AA workflow. They do not
  form one cross-job transaction: inspect both publications during the switch.

## Launch checks

1. Read the released methodology and API docs. Record the actual version, index
   fields, evaluation membership, score scales, cost/token definitions and source
   date. Do not assume coding, agentic or capability indices changed with the
   Intelligence Index.
2. Run a read-only API preflight:
   `pnpm data:sync-artificial-analysis --report=.tmp/aa-v5-api-report.json`.
   Run a fresh rich-data preflight with a new output filename:
   `pnpm exec tsx scripts/scrape-artificial-analysis-public.ts --match-db --output .tmp/aa-v5-public.json`.
   Use existing maintenance credentials; keep matching payloads private.
3. Compare model/configuration coverage, missing values and source UUID ownership
   with the previous snapshot. Inspect raw fields for additions or renamed
   metrics. Add reviewed mappings and fixtures using the published definitions.
   Preserve null, zero, negative scores and distinct configurations.
4. Check both workflow jobs and their actual published versions. Independent
   jobs can temporarily serve different majors. Validate the single AA search
   entry, canonical page, model pages and rankings all select v5 consistently.
   Never join v4 costs or token usage to v5 scores.
5. Read back the production public API snapshot ID, methodology and several
   configurations against AA, including a model with multiple efforts and one
   missing a metric. Confirm new evaluations are displayed with correct labels
   and units; inspect desktop/mobile after any display change.

## If the rollout changes the contract

Keep validation strict. An API/documentation mismatch or missing version should
fail publication and retain the last valid data. Do not bypass version checks,
guess a version, copy v4 scores to v5, or normalize unknown benchmark scales.
The current parsers require a dotted methodology such as `5.0`; a bare `v5`
heading needs a reviewed parsing change once its authoritative meaning is known.

Review new fields in `public-page.ts`, `artificialAnalysisDashboard.ts`, dashboard
sections/matrices, and the public API types. Raw storage alone does not make a
new evaluation visible. Verify the actual release before claiming v5 readiness.
