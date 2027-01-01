# V11 routing evaluation

V9 remains the default for balanced text routing. In an isolated gateway environment set GATEWAY_ROUTING_ALGORITHM=v9-shadow-v11 to compare decisions without sending duplicate traffic. The gateway logs one routing shadow event per eligible multi-route request with the live and candidate provider, route disagreement, endpoint, pool size and selection method. Count changed events divided by total events for disagreement. Compare provider shares on the same events. Changes are predictions and do not measure alternative latency or success. Explicit orders, non-text, single-route and testing requests are excluded. Set v9 to stop comparison. Only an explicit v11 setting activates it. The switchback still compares v8 and v9. No production setting was changed.

## Policy

- Use each provider's successful completions to maintain 10-second, 60-second and 10-minute estimates for time to first token (TTFT) and throughput. Late samples are discounted by observation time. Missing throughput leaves the previous speed intact.
- When observations are sparse, blend toward that provider's longer history. The fast estimate gains influence over five effective recent observations, up to 90% for deterioration and 60% for improvement. Quiet time alone cannot move an estimate toward another provider's speed.
- Retain the v9 share curve for routes within 20% of minimum cost, and for routes carrying error penalties. Above that premium, recent successes narrow the share curve, reducing traffic to expensive alternatives. Uncertainty widens it back toward v9. No extra stale-route probes are added.
- This is a ranking change. Existing breaker admission, sticky sessions, eligibility, explicit orders and non-text routing remain in place. Emergency recovery, per-request length learning and concurrency experiments are separate simulator prototypes. The shared health reducer records the extra aggregates even for older policies, with some additional computation and snapshot size. Old snapshots work without the optional fields.

## Simulation

29 workloads × 10 seeds × 3 gateway versions per split. Each workload and seed has equal weight. After correcting the simulator to measure throughput from upstream start, development scored 173,809 requests per policy and confirmation scored 170,384. The confirmation set uses fresh seeds on the same scenarios. One control repeats the throughput scenario with a disabled candidate.

The balanced loss adds elapsed time, an additional first-token wait, one millisecond per microdollar of spend and a 30-second terminal failure penalty. Lower is better. These weights are illustrative. Mean elapsed time includes failed and blocked requests. Successful p95 is averaged across runs. The paired bootstrap over seeds is exploratory.

| Confirmation | V9 | V10 | V11 |
| --- | ---: | ---: | ---: |
| Loss, ms equivalent | 7580.84 | 7391.01 | 7327.64 |
| Mean elapsed, ms | 3607.22 | 3434.15 | 3388.45 |
| Successful p95, ms | 6444.75 | 6330.27 | 6237.55 |
| Mean successful TTFT, ms | 375.97 | 360.33 | 353.25 |
| USD per 1,000 requests | 2.611 | 2.610 | 2.599 |
| Retries per run | 10.28 | 10.21 | 10.38 |

V11 reduced loss by 253 ms equivalent against v9 (95% paired interval 231–275) and 63 against v10 (51–76). Mean success was unchanged. The development reduction versus v9 was 240 ms equivalent. A more aggressive early weighting rule increased timeout exposure and was dropped before the final runs.

| Scenario | V9 loss | V10 loss | V11 loss | V11 minus v9 elapsed, ms | V11 minus v9 retries/run |
| --- | ---: | ---: | ---: | ---: | ---: |
| mixed-requests | 7485 | 7544 | 7540 | 57.9 | 0.0 |
| loose-caps | 3258 | 3258 | 3150 | -25.6 | 0.0 |
| steady | 5641 | 5641 | 5641 | 0.0 | 0.0 |
| equal | 5200 | 5200 | 5200 | 0.0 | 0.0 |
| throughput | 7629 | 6816 | 6658 | -970.5 | 0.0 |
| first-token | 7123 | 6551 | 6454 | -252.2 | 0.0 |
| gradual | 6507 | 6377 | 6331 | -176.3 | 0.0 |
| flapping | 7147 | 6983 | 7002 | -144.9 | 0.0 |
| jitter | 5306 | 5308 | 5307 | 0.9 | 0.0 |
| sparse | 7598 | 7563 | 7578 | -20.0 | 0.0 |
| feedback-lag | 7969 | 7451 | 7356 | -613.1 | 0.0 |
| cold-workers | 7629 | 6844 | 6748 | -881.0 | 0.0 |
| timeout | 6440 | 6440 | 6440 | 0.0 | 0.0 |
| intermittent | 5994 | 5994 | 5994 | 0.0 | 0.0 |
| rate-limit | 6024 | 6024 | 6024 | 0.0 | 0.0 |
| stream-break | 6881 | 6881 | 6881 | 0.0 | 0.0 |
| price-change | 6234 | 6234 | 6008 | 50.9 | 0.0 |
| price-vs-speed | 6922 | 6922 | 6922 | 0.0 | 0.0 |
| slow-becomes-fast | 4343 | 4306 | 4306 | -37.2 | 0.0 |
| stays-slow | 6382 | 6409 | 6377 | -5.0 | 0.0 |
| long-output | 16723 | 15492 | 14804 | -1918.4 | 0.0 |
| short-output | 3394 | 3185 | 3158 | -113.1 | 0.0 |
| correlated | 7477 | 7346 | 7276 | -186.5 | -2.9 |
| six-providers | 7197 | 7030 | 7010 | -140.4 | 0.0 |
| burst-capacity | 6013 | 6013 | 6013 | 0.0 | 0.0 |
| capacity-expands | 5881 | 5881 | 5881 | 0.0 | 0.0 |
| all-down | 28707 | 28707 | 28707 | 0.0 | 0.0 |
| disabled-fastest | 7629 | 6816 | 6658 | -970.5 | 0.0 |
| mixed-burst-slowdown | 9111 | 9123 | 9076 | 0.8 | 5.8 |

The mixed-size workload took 58 ms longer than v9. The mixed burst with a slowdown produced 74.8 retries per run against 69.0 on v9. The all-down case remains poor across all three algorithms, with just 10.74% success in the 90 seconds after recovery. No simulated gain here justifies bypassing breaker admission.

## Reproduction

From the API app in a fresh PowerShell session, use the offline configuration. The runner sets the algorithm in the test process and verifies the reported version for each simulation.

```powershell
$env:ROUTING_STACK = "1"
$env:STACK_SPLIT = "v11-confirmation"
pnpm exec vitest run --config scripts/routing-simulator/vitest.config.ts scripts/routing-simulator/experiments.test.ts
```

Use `v11-development` for the other split. The ignored reports are under `results/stack`.

## Historical evaluation

Fixed-history replay uses earlier completions to predict provider performance. Matched comparisons use similar successful requests to approximate alternative outcomes. They cannot establish a causal speedup, measure feedback from changed routing or estimate reliability under different traffic. Keep operational results and input extracts out of source control.

Run the dedicated offline Vitest configuration from the API app. Set ROUTING_OBSERVATIONS to the absolute path of an approved local numeric JSON extract. The strict input schema in [historical.test.ts](./historical.test.ts) defines the row order. Use ascending relative completion milliseconds, a zero-based anonymous provider index and a corresponding rates array in dollars per million tokens. Prices for unavailable meters are omitted. Do not supply prompts, credentials or customer identifiers. The aggregate report is written under the ignored results directory.

```powershell
pnpm exec vitest run --config scripts/routing-simulator/vitest.config.ts scripts/routing-simulator/historical.test.ts
```
