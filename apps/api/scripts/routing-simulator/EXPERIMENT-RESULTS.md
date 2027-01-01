# Routing experiments against v10

These results come from offline simulations. The gateway defaults and production settings were unchanged. The [benchmark guide](./POLICY-BENCHMARK.md) describes the workloads and reproduction commands.

## Confirmation runs

All ten variants saw the same arrival sequences across 28 workloads and ten fresh seeds. The development and confirmation matrices each ran 2,800 simulations. Each workload carries equal weight. The held-out seeds cover the same synthetic workloads, so these estimates do not imply a production traffic mix.

Positive values below mean a reduction in loss relative to v10, in equivalent milliseconds per scored request. The score includes elapsed time, an extra weight on successful provider first-token latency, simulated token spend and a 30-second terminal failure penalty.

| Addition | Alone | Incremental | Cumulative |
| --- | ---: | ---: | ---: |
| Emergency recovery | 343.23 | 343.23 | 343.23 |
| Slowdown detection | 102.30 | 102.30 | 445.53 |
| Request size prediction | 39.20 | 39.20 | 484.74 |
| Stale-route exploration | 2.86 | 1.43 | 486.17 |
| Capacity awareness | 1.02 | 1.02 | 487.19 |

The full stack reduced mean loss from 7,332.66 to 6,845.48, a 6.64% improvement. The paired 95% bootstrap interval for the reduction was 448–523 equivalent milliseconds. Excluding the simultaneous outage, loss fell 2.28% and mean elapsed time fell from 3,464 to 3,355 ms. This comparison includes the disabled-provider control that repeats the throughput incident.

## Where the gains came from

- Emergency recovery raised mean success over the 90 seconds after service returned from 11.77% to 90.50%. Upstream attempts for requests arriving during the outage rose from 34.9 to 76.4 per run. A global probe budget and a multi-isolate stress test are prerequisites for using this strategy outside the simulator.
- Slowdown detection reduced mean time during the throughput scenario from 3,891 to 3,591 ms. Successful p95 stayed at 10,300 ms. The gradual slowdown scenario saw no improvement.
- Request-size prediction reduced mixed-workload mean time from 3,036 to 2,666 ms and successful p95 from 7,465 to 4,650 ms. This prototype only learns from observed outcomes grouped by exact requested output ceiling. Only two of the 28 scenarios supply this signal.
- Exploration saved 38 ms when the slow provider became fast and cost 19 ms when it stayed slow. The incremental confirmation interval spanned a 1.62 ms loss to a 4.91 ms gain. A separate 29-workload validation found a small average gain of 3.46 ms. Keep this option separate while collecting more varied evidence.
- Capacity awareness cut burst retries from 100.8 to 13.4 per run. When capacity expanded, retries fell from 58.3 to 12.4, while mean elapsed time increased by 0.63 ms.

## Interaction under simultaneous load

A separate validation added a traffic burst during which the low-latency provider slowed down and the other provider had a concurrency limit. Requests alternated between short and long output ceilings. Slowdown detection alone increased retries from 121.9 to 170.0. The full stack still produced 152.9 retries because the capacity rule excluded the slower alternative. Allowing it when the other choice was saturated reduced retries to 74.9.

A second run on fresh seeds reproduced the issue and the improvement.

| Policy | Mean time | Successful p95 | Retries per run |
| --- | ---: | ---: | ---: |
| v10 | 4,888 ms | 13,900 ms | 119.2 |
| Capacity only | 4,849 ms | 13,810 ms | 58.5 |
| Original stack | 4,860 ms | 13,900 ms | 159.6 |
| Stack allowing slower healthy fallback | 4,831 ms | 13,830 ms | 67.9 |

The amended rule had the lowest mean time in this stress check. Capacity alone produced fewer retries. This additional rule was tested only on the combined workload. Recheck the broader matrix, regional effects, request-specific constraints, real token distributions and provider quotas before drawing deployment conclusions.
