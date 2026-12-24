import { scenarioSchema, type Scenario } from "./schema";

export const incident = 60_000;
export const recovery = 150_000;
const durationMs = 240_000;
type Phase = { atMs: number; behavior: Record<string, unknown>; inputUsdPerMillion?: number };
const phase = (atMs: number, generationMs: number, extra = {}): Phase => ({
  atMs, behavior: { inputTokens: 2000, outputTokens: 200, latencyMs: 300, generationMs, ...extra },
});
const provider = (id: string, phases: Phase[], price = 1) => ({
  id, phases, inputUsdPerMillion: price, outputUsdPerMillion: 3 * price,
});
const fast = phase(0, 2000);
const restored = phase(recovery, 2000);
const slow = phase(incident, 10000);
const peer = provider("b", [phase(0, 3100)]);
const change = (during: Phase) => [provider("a", [fast, during, restored]), peer];

export function policyScenarios(seed: number): Scenario[] {
  const make = (name: string, providers: unknown[] = change(slow), options = {}) => scenarioSchema.parse({
    name, seed, durationMs, healthBackend: "coordinated", sampleMs: 5000, traceEvery: 500,
    traffic: [{ untilMs: durationMs, rps: 3, arrival: "poisson" }], providers, ...options,
  });
  const noise = (id: string, min: number, max: number) => provider(id, [
    phase(0, 0, { generationMs: { kind: "uniform", min, max } }),
  ]);
  // A starts quickly. B has higher sustained throughput. Request limits
  // are visible at admission, actual lengths only arrive on completion.
  const caps = Array.from({ length: 24 }, (_, i) => ({ atMs: i * 10000, maxTokens: i % 2 ? 1024 : 64 }));
  function mixed(name: string, informative: boolean) {
    const pool = [["a", 100, 50], ["b", 900, 160]] as const;
    return make(name, pool.map(([id, latencyMs, tps]) =>
      provider(id, caps.map(({ atMs, maxTokens }, i) => {
        const outputTokens = informative && maxTokens > 128 ? (i % 3 ? 600 : 400) : 40;
        return phase(atMs, 1000 * outputTokens / tps, { latencyMs, outputTokens });
      }))), { requestCaps: caps });
  }
  return [
    mixed("mixed-requests", true), mixed("loose-caps", false),
    make("steady", [provider("a", [fast]), peer]),
    make("equal", [provider("a", [fast]), provider("b", [fast])]),
    make("throughput"),
    make("first-token", change(phase(incident, 2000, { latencyMs: 3500 }))),
    make("gradual", [provider("a", [fast, phase(incident, 3200), phase(90000, 4800), phase(120000, 7000), restored]), peer]),
    make("flapping", [provider("a", [fast, slow, phase(75000, 2000), phase(90000, 10000),
      phase(105000, 2000), phase(120000, 10000), restored]), peer]),
    make("jitter", [noise("a", 500, 3500), noise("b", 800, 3700)]),
    make("sparse", change(slow), { traffic: [{ untilMs: durationMs, rps: 0.2 }] }),
    make("feedback-lag", change(slow), { healthFeedbackDelayMs: 30000 }),
    make("cold-workers", change(slow), { localCacheResetMs: [65000, 95000, 125000, 155000, 185000] }),
    make("timeout", change(phase(incident, 2000, { failureRate: 1, failureStatus: 504, failureDurationMs: 6000 }))),
    make("intermittent", change(phase(incident, 2000, { failureRate: 0.2, failureStatus: 500, failureDurationMs: 2000 }))),
    make("rate-limit", change(phase(incident, 2000, { failureRate: 0.7, failureStatus: 429 }))),
    make("stream-break", change(phase(incident, 2000, { midStreamError: true }))),
    make("price-change", [provider("a", [fast, { ...phase(incident, 2000), inputUsdPerMillion: 4 },
      { ...restored, inputUsdPerMillion: 1 }]), peer]),
    make("price-vs-speed", [provider("a", [fast], 2), peer]),
    make("slow-becomes-fast", [provider("a", [phase(0, 10000), phase(incident, 800)]), peer]),
    make("stays-slow", [provider("a", [phase(0, 10000)]), peer]),
    make("long-output", [provider("a", [phase(0, 5000, { outputTokens: 1000 }),
      phase(incident, 20000, { outputTokens: 1000 }), phase(recovery, 5000, { outputTokens: 1000 })]),
      provider("b", [phase(0, 9000, { outputTokens: 1000 })])]),
    make("short-output", [provider("a", [phase(0, 120, { outputTokens: 12 }),
      phase(incident, 120, { outputTokens: 12, latencyMs: 1400 }), phase(recovery, 120, { outputTokens: 12 })]),
      provider("b", [phase(0, 180, { outputTokens: 12, latencyMs: 450 })])]),
    make("correlated", [provider("a", [fast, phase(incident, 8000, { failureRate: 0.15 }), restored]),
      provider("b", [phase(0, 3100), phase(incident, 7000, { failureRate: 0.3 }), phase(recovery, 3100)]),
      provider("c", [phase(0, 4000)], 1.25)]),
    make("six-providers", [...change(slow), ...[3, 4, 5, 6].map(i =>
      provider("p" + i, [phase(0, 1100 * i)], 2.5 / i))]),
    make("burst-capacity", [provider("a", [phase(0, 2000, { capacity: 6 })]), peer], {
      traffic: [{ untilMs: incident, rps: 2 }, { fromMs: incident, untilMs: recovery, rps: 10 },
        { fromMs: recovery, untilMs: durationMs, rps: 2 }],
    }),
    make("capacity-expands", [provider("a", [phase(0, 2000, { capacity: 4 }), phase(recovery, 2000, { capacity: 30 })]), peer],
      { traffic: [{ untilMs: durationMs, rps: 7 }] }),
    make("all-down", ["a", "b"].map(id => provider(id, [fast,
      phase(incident, 2000, { failureRate: 1 }), restored]))),
    make("disabled-fastest", [...change(slow), { ...provider("off", [phase(0, 10)]),
      candidate: { providerRoutingStatus: "disabled" } }]),
  ];
}
