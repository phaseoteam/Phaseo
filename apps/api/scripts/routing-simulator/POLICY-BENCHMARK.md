# Comparing balanced text routing policies

Run these commands in PowerShell from the API app. The simulator's Vitest configuration replaces Worker bindings with an in-memory runtime and blocks outbound network access. No credentials or provider traffic are required.

```powershell
$env:ROUTING_BENCH = "1"
$env:ROUTING_SPLIT = "development"
pnpm exec vitest run --config scripts/routing-simulator/vitest.config.ts scripts/routing-simulator/policy-benchmark.test.ts
```

Freeze the candidate before repeating with `ROUTING_SPLIT` set to `holdout`. Each split uses ten different deterministic seeds for the same 28 workloads. Use new seeds and unseen workloads for a future independent confirmation once results influence tuning.

The local report in `results/<split>/benchmark.json` includes source fingerprints, scenario summaries, paired deltas and per-seed results with 15-second windows. Runs overwrite the same split. The benchmark fails on broken invariants. A completed run can still have flags that need review.

## Isolating changes to v10

For comparisons of the actual gateway versions, see [the v11 evaluation](./V11-RESULTS.md). Use the v11 splits with the same command below. Both use full upstream duration for throughput. Older experiment reports used post-first-token time, so their absolute values are not directly comparable.

Run from the API app in a fresh PowerShell session. These experiments exist only in the simulator. No Worker configuration enables them.

```powershell
$env:ROUTING_STACK = "1"
$env:STACK_SPLIT = "development"
pnpm exec vitest run --config scripts/routing-simulator/vitest.config.ts scripts/routing-simulator/experiments.test.ts
```

Repeat with `STACK_SPLIT` set to `confirmation` for ten fresh seeds. For a quick check, set `STACK_STAGE` to one feature name and optionally set `STACK_CASES` to comma-separated scenario names. A single stage uses three seeds and compares v10, that feature alone, the preceding stack and the new stack. Clear both variables for full runs.

Three more splits examine interactions. Use `validation` for ten new seeds comparing v10, the stack without exploration and the full stack across the 28 workloads plus a simultaneous burst, slowdown and mixed request sizes. Use `stress` to isolate each component on that additional workload with the validation seeds. Use `stress-check` to repeat that analysis with fresh seeds. These last two include an additional variant that permits a slower healthy route when the preferred route appears saturated. Only the stress workload exercises this variant in the reported tests.

The full matrix contains v10, five independent experiments and four additional cumulative experiments. The first cumulative experiment is identical to the first independent one. Each full run stores paired measurements in `results/stack/<split>.json`. Each scenario has equal weight in the overall loss delta. The bootstrap samples seeds, preserving all scenarios and policy pairs together. Compare each cumulative row with the preceding row for the incremental effect. The results depend on the order of additions. They do not identify every possible interaction.

| Stage | Mechanism | Check |
| --- | --- | --- |
| recovery | If the entire pool is unavailable, shorten new backoff to at most five seconds and admit at most one eligible probe per second per simulated isolate. Keep the existing five-success recovery rule. | Recovery success and upstream attempts during the outage |
| change | A one-sided cumulative sum detects sustained increases in normalized service time. Temporarily move 90% of affected first choices to another route when available. | Sudden drops, flapping, noisy traffic and gradual decline |
| context | Estimate elapsed time plus first-token latency per provider and requested output ceiling. Require three observations and a 10% predicted improvement including the v10 price estimate. | Mixed lengths and loose limits where the ceiling poorly predicts length |
| explore | Give one stale alternative up to a 5% chance based on age and decayed successful observations. | Providers that improve versus providers that remain slow |
| capacity | Learn a temporary concurrency ceiling from clustered 429s and previously accepted load. Prefer a less loaded alternative until the estimate expires. | Retries during a burst, capacity increases and random 429s |

The policy sees completed feedback after the configured delay. The capacity estimate uses client-visible outstanding requests, including pending rejections. The simulator alone knows server occupancy. Only the mixed and loose-cap fixtures supply request ceilings. In these fixtures, both providers receive the same generated workload. The lab uses no production data. It has no shared probe budget across isolates and does not model global concurrency, sticky-cache economics or regional demand. The gateway's v10 traces describe the initial ranking before the experimental first-choice adjustments. The recorded attempts reflect actual routing.

## What this measures

- Each run starts with 60 seconds of warm-up. Score the next 180 seconds, including retries and terminal failures. Most incidents run from second 60 to 150. For persistent changes and controls, the recovery metric simply covers the final 90 seconds.
- Compare v9, v10 and round robin with identical arrivals and provider-specific random draws keyed by request. Round robin still respects router eligibility and breaker admission. Different decisions change future observations and capacity.
- Inspect success, blocked traffic, retries, time to first token including prior attempts, successful p95, p99, spend and provider shares together. Fast failures reduce raw average duration. A low mean alone is insufficient.
- The illustrative balanced loss adds total elapsed milliseconds, successful provider first-token time, one millisecond per microdollar of successful token spend and 30 seconds for terminal failure. Failed attempts incur elapsed time but no token bill. Treat these weights as hypotheses. Speed and budget reference gaps use zero and three milliseconds per microdollar respectively.
- Summaries average seeds equally. The paired 95% percentile bootstrap resamples ten seed-level differences 2,000 times. A negative delta favors v10. Intervals are exploratory and unadjusted for multiple scenarios. The disabled-provider check repeats the throughput workload with an ineligible option.
- Review flags for higher loss, lower success, higher p95 or spend, weak post-incident success, and loss above round robin. These are research thresholds, not deployment criteria.

## What the reference knows

The reference sees the current phase's expected cost, latency and failure probability. It cannot see the realized outcome of any request. It assumes independent attempts, frozen conditions during retries, a single attempt per provider and no restrictions beyond the benchmark's configured eligibility. The first-choice gap is the extra expected loss from putting the actual first admitted provider ahead of the optimal fallback order. It excludes later ranking mistakes. A fully blocked request receives the nonnegative excess of its failure penalty over the reference. Capacity depends on policy, so that scenario has no independent gap.

The simulator runs one isolate with simulated RPC and KV. Worker resets and delayed health events approximate some effects of distributed execution. No WAN, live quotas or real provider traffic are measured. Historical attempts only reveal outcomes for selected providers. Do not score unseen providers as successes or use future completions as inputs. For real calibration, partition by model, endpoint, region and workload, exclude customer and gateway failures, retain provider-owned failures and capacity rejections separately, and preserve timing, token mix and retry order. Off-policy estimates also require adequate coverage and logged selection probabilities or a randomized comparison.

## Extending the suite

Add a workload in `policy-scenarios.ts`. Keep the controlled request size consistent across providers. Extend the oracle before adding unsupported distributions, eligibility rules, discounts or sticky-cache economics. Add a candidate in the test's comparison function with an assertion on the actual algorithm version. Keep reference state isolated from the router. Compare independent holdouts against both the incumbent and round robin before considering any traffic experiment.
