import { afterEach, expect, test, vi } from "vitest";
import { mkdirSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { emptyHealth } from "../../src/pipeline/execute/health-evidence";
import { Capacity, ChangeDetector, Experiment, exploreProbability, features, type Feature } from "./experiments";
import { simulate } from "./simulator";
import { policyScenarios, incident, recovery } from "./policy-scenarios";
import { evaluate } from "./policy-evaluation";
import { keyedSeed, random } from "./events";
import { fingerprint } from "./provenance";

afterEach(() => vi.unstubAllEnvs());

test("isolated rate limits do not impose a cap and capacity estimates expire", () => {
  const state = new Capacity();
  state.observe(5, true, false, 0);
  state.observe(6, false, true, 100);
  expect(state.saturated(6, 100)).toBe(false);
  state.observe(6, false, true, 200);
  expect(state.saturated(6, 200)).toBe(true);
  expect(state.saturated(5, 200)).toBe(false);
  expect(state.saturated(6, 8200)).toBe(false);
});

test("exploration favors stale, under-sampled routes with a fixed ceiling", () => {
  expect(exploreProbability(10000, 0)).toBe(0);
  expect(exploreProbability(50000, 0)).toBe(0.05);
  expect(exploreProbability(50000, 10)).toBeLessThan(exploreProbability(50000, 1));
});

test("a sustained slowdown trips the detector, a straggler cannot re-open it", () => {
  const detector = new ChangeDetector();
  for (let i = 0; i < 5; i++) detector.update(1000, i, i + 1000);
  detector.update(4000, 6, 4006);
  expect(detector.slow(4006)).toBe(false);
  detector.update(4000, 7, 4007);
  expect(detector.slow(4007)).toBe(true);
  detector.update(1000, 4008, 5008);
  detector.update(6000, 8, 6008);
  expect(detector.slow(6008)).toBe(false);
});

test("request features stay separate from unobserved response lengths", () => {
  const [mixed, loose] = policyScenarios(1);
  expect(mixed.requestCaps).toEqual(loose.requestCaps);
  expect(mixed.providers[0].phases[1].behavior.outputTokens).toBeGreaterThan(loose.providers[0].phases[1].behavior.outputTokens);
});

test("emergency probes respect backoff, pool budget and healthy alternatives", () => {
  const experiment = new Experiment(["recovery"]);
  const a = emptyHealth("responses", "m", "a"), b = { ...a, provider: "b" };
  const next = { ...a, breaker: "open" as const, breaker_attempts: 1, breaker_until_ms: 30000 };
  experiment.onBreaker(a, next, [a, b], 0);
  expect(next.breaker_until_ms).toBe(30000);
  experiment.onBreaker(a, next, [a, { ...b, breaker: "open" }], 0);
  expect(next.breaker_until_ms).toBe(5000);
  expect(experiment.admit("blocked", 5000, true, 4999)).toBe("blocked");
  expect(experiment.admit("blocked", 5000, false, 5000)).toBe("blocked");
  expect(experiment.admit("blocked", 5000, true, 5000)).toBe("probe");
  expect(experiment.admit("probe", 5000, true, 5500)).toBe("blocked");
  expect(experiment.admit("blocked", 5000, true, 6000)).toBe("probe");
});

async function measure(s: ReturnType<typeof policyScenarios>[number], enabled: readonly Feature[], version = "v10") {
  vi.stubEnv("ROUTING_SIM_ALGORITHM", version);
  const sim = await simulate(s, enabled);
  expect(sim.metadata.algorithm).toBe("routing-cost-" + version);
  expect(sim.metadata.blockedNetworkAttempts).toBe(0);
  const m = evaluate(sim);
  const during = sim.requests.filter(r => r.atMs >= incident && r.atMs < recovery);
  const attempts = during.flatMap(r => r.attempts.filter(a => a.admission !== "blocked"));
  expect(Number.isFinite(m.lossMs)).toBe(true);
  return { requests: m.requests, loss: m.lossMs, mean: m.meanMs, p95: m.successfulP95LatencyMs,
    success: m.successRate, spend: m.usdPer1000, recovered: m.recoverySuccess, retries: m.retries,
    blocked: m.noAdmission, attempts: attempts.length, limits: attempts.filter(a => a.status === 429).length,
    gap: m.reference?.balancedGapMs, ttft: m.meanSuccessTtftMs };
}

const mean = (x: number[]) => x.reduce((a,b) => a+b,0) / x.length;
function interval(deltas: number[]) {
  const rng = random(213);
  const draws = Array.from({ length: 2000 }, () => mean(deltas.map(() => deltas[Math.floor(rng()*deltas.length)]))).sort((a,b) => a-b);
  return { delta: mean(deltas), low: draws[49], high: draws[1949] };
}

test.runIf(process.env.ROUTING_STACK === "1")("paired component and cumulative benchmark", async () => {
  const split = process.env.STACK_SPLIT ?? "development";
  const compareVersions = split === "v11-development" || split === "v11-confirmation";
  if (!compareVersions && !["development", "confirmation", "validation", "stress", "stress-check"].includes(split)) throw new Error("Unknown split");
  const selected = process.env.STACK_STAGE;
  const stage = features.findIndex(f => f === selected);
  if (selected && stage < 0) throw new Error("Unknown stage");
  const groups = new Map<string, readonly Feature[]>([["v10", []]]);
  const labels = features.map((f,i) => features.slice(0,i+1).join("+"));
  features.forEach((f,i) => {
    if (selected && stage !== i) return;
    groups.set(f, [f]);
    if (i) groups.set(labels[i-1], features.slice(0,i));
    groups.set(labels[i], features.slice(0,i+1));
  });
  const validating = split === "validation";
  if (compareVersions) {
    if (selected) throw new Error("Version comparisons run the actual gateway algorithms");
    groups.clear();
    for (const version of ["v9", "v10", "v11"]) groups.set(version, []);
  }
  const stressOnly = split === "stress" || split === "stress-check";
  if (stressOnly && selected) throw new Error("Stress runs compare all stages");
  if (stressOnly) groups.set("prefer-headroom", [...features, "preferHeadroom"]);
  if (validating) {
    if (selected) throw new Error("Validation must use the fixed comparison groups");
    groups.clear();
    groups.set("v10", []);
    groups.set("without-exploration", features.filter(f => f !== "explore"));
    groups.set("full", features);
  }
  const schedules = Array.from({ length: selected ? 3 : 10 }, (_,i) => {
    const seedGroup = compareVersions ? "end-to-end-" + split : split === "stress" ? "validation" : split;
    const scenarios = policyScenarios(keyedSeed("stack-" + seedGroup + "-" + i));
    if (validating || stressOnly || compareVersions) {
      const stress = structuredClone(scenarios.find(s => s.name === "mixed-requests")!);
      stress.name = "mixed-burst-slowdown";
      stress.traffic = [
        { fromMs: 0, untilMs: incident, rps: 2, arrival: "poisson" },
        { fromMs: incident, untilMs: recovery, rps: 8, arrival: "poisson" },
        { fromMs: recovery, untilMs: stress.durationMs, rps: 3, arrival: "poisson" },
      ];
      for (const phase of stress.providers[0].phases) {
        if (phase.atMs >= incident && phase.atMs < recovery) phase.behavior.latencyMs = 1800;
      }
      for (const phase of stress.providers[1].phases) phase.behavior.capacity = 12;
      if (stressOnly) return [stress];
      scenarios.push(stress);
    }
    return scenarios;
  });
  const filter = process.env.STACK_CASES?.split(",");
  const cases = schedules[0].map(s => s.name).filter(name => !filter || filter.includes(name));
  expect(cases.length).toBeGreaterThan(0);
  const rows = [];
  for (const name of cases) {
    for (const schedule of schedules) {
      const scenario = schedule.find(s => s.name === name)!;
      const results: Record<string, Awaited<ReturnType<typeof measure>>> = {};
      for (const [group, enabled] of groups) {
        results[group] = await measure(scenario, enabled, compareVersions ? group : "v10");
        expect(results[group].requests).toBe(results[compareVersions ? "v9" : "v10"].requests);
      }
      rows.push({ name, seed: scenario.seed, results });
    }
    const matches = rows.filter(r => r.name === name);
    const baseline = compareVersions ? "v9" : "v10";
    console.log(name, [...groups.keys()].map(g => Math.round(mean(matches.map(r => r.results[g].loss - r.results[baseline].loss)))).join(" "));
  }
  const summary = [...groups.keys()].map(group => {
    const index = labels.indexOf(group);
    const previous = compareVersions ? (group === "v11" ? "v10" : "v9") :
      group === "prefer-headroom" ? labels.at(-1)! : group === "full" ? "without-exploration" :
      index > 0 && groups.has(labels[index - 1]) ? labels[index - 1] : "v10";
    const vs = (base: string) => interval(schedules.map(schedule => mean(rows.filter(r => r.seed === schedule[0].seed)
      .map(r => r.results[group].loss - r.results[base].loss))));
    return { group, previous, total: vs(compareVersions ? "v9" : "v10"), incremental: vs(previous) };
  });
  const dir = resolve("scripts/routing-simulator/results/stack");
  mkdirSync(dir, { recursive: true });
  const filename = (selected ?? split) + (filter ? "-focused" : "");
  writeFileSync(resolve(dir, filename + ".json"), JSON.stringify({ split, cases, summary, rows, provenance: fingerprint() }, null, 2));
}, 900000);
