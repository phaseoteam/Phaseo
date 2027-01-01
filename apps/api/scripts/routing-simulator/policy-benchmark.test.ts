import { expect, test, vi } from "vitest";
import { mkdirSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { keyedSeed, random } from "./events";
import { policyScenarios } from "./policy-scenarios";
import { evaluate, profiles, reference } from "./policy-evaluation";
import { fingerprint } from "./provenance";
import { simulate } from "./simulator";

const mean = (values: number[]) => values.reduce((a, b) => a + b, 0) / values.length;

function pairedInterval(deltas: number[]) {
  const rng = random(7919);
  const draws = Array.from({ length: 2000 }, () =>
    mean(deltas.map(() => deltas[Math.floor(rng() * deltas.length)]))).sort((a, b) => a - b);
  return { delta: mean(deltas), low: draws[49], high: draws[1949] };
}

test("reference uses expected retry cost and handles ties and guaranteed failures", () => {
  const ref = reference([{ id: "flaky", loss: 700, retry: 0.5 }, { id: "stable", loss: 1000, retry: 0 },
    { id: "down", loss: 60, retry: 1 }, { id: "tie", loss: 1000, retry: 0 }]);
  expect(ref.best).toBe(1000);
  expect(Object.fromEntries(ref.gaps)).toEqual({ flaky: 200, stable: 0, down: 60, tie: 0 });
});

async function compare(scenario: ReturnType<typeof policyScenarios>[number]) {
  async function run(policy: "v9" | "v10" | "round_robin") {
    vi.stubEnv("ROUTING_SIM_ALGORITHM", policy === "v10" ? "v10" : "v9");
    const result = await simulate({ ...scenario, strategy: policy === "round_robin" ? policy : "router" });
    expect(result.metadata.algorithm).toBe(policy === "v10" ? "routing-cost-v10" : "routing-cost-v9");
    expect(result.metadata.blockedNetworkAttempts).toBe(0);
    const scores = evaluate(result);
    expect(Number.isFinite(scores.lossMs)).toBe(true);
    return scores;
  }
  try {
    const v9 = await run("v9"), v10 = await run("v10"), baseline = await run("round_robin");
    expect(v10.requests).toBe(v9.requests);
    expect(baseline.requests).toBe(v9.requests);
    return { seed: scenario.seed, name: scenario.name, v9, v10, baseline };
  } finally { vi.unstubAllEnvs(); }
}

test("identical providers have zero regret and policy-independent outcomes", async () => {
  const result = await compare(policyScenarios(42).find(s => s.name === "equal")!);
  expect(result.v10.reference?.balancedGapMs).toBe(0);
  expect(result.v10.lossMs).toBe(result.v9.lossMs);
  expect(result.v10.lossMs).toBeCloseTo(5200);
  expect(result.v10.successRate).toBe(1);
});

test.runIf(process.env.ROUTING_BENCH === "1")("paired offline routing benchmark", async () => {
  const split = process.env.ROUTING_SPLIT ?? "development";
  if (!["development", "holdout"].includes(split)) throw new Error("Unknown split");
  const seeds = Array.from({ length: 10 }, (_, i) => keyedSeed(split + "-" + i));
  const cases = seeds.map(policyScenarios);
  const rows = [];
  const summary = [];
  for (const [i, scenario] of cases[0].entries()) {
    const pairs = [];
    for (const scenarios of cases) pairs.push(await compare(scenarios[i]));
    rows.push(...pairs);
    const loss = pairedInterval(pairs.map(p => p.v10.lossMs - p.v9.lossMs));
    const metrics = (key: "v9" | "v10" | "baseline") => {
      const avg = (select: (score: ReturnType<typeof evaluate>) => number | null) => {
        const values = pairs.map(p => select(p[key])).filter((x): x is number => x !== null);
        return values.length ? mean(values) : null;
      };
      return { loss: avg(s => s.lossMs), meanMs: avg(s => s.meanMs), p95: avg(s => s.successfulP95LatencyMs),
        success: avg(s => s.successRate), recoverySuccess: avg(s => s.recoverySuccess),
        blocked: avg(s => s.noAdmission / s.requests), spend: avg(s => s.usdPer1000), gap: avg(s => s.reference?.balancedGapMs ?? null) };
    };
    const v9 = metrics("v9"), v10 = metrics("v10"), baseline = metrics("baseline");
    const flags = [];
    if (loss.low > 0) flags.push("higher loss");
    if (v10.recoverySuccess !== null && v10.recoverySuccess < 0.99) flags.push("recovery success below 99%");
    if (v10.loss! > baseline.loss! * 1.01) flags.push("loss >1% above round robin");
    if (v10.success! < v9.success! - 0.001) flags.push("success down >0.1pp");
    if (v9.p95 && v10.p95 && v10.p95 > v9.p95 * 1.05) flags.push("p95 up >5%");
    if (v9.spend && v10.spend! > v9.spend * 1.05) flags.push("cost up >5%");
    summary.push({ name: scenario.name, v9, v10, baseline, loss, flags });
    console.log(scenario.name, Math.round(loss.delta), flags.join(", "));
  }
  const dir = resolve("scripts/routing-simulator/results", split);
  mkdirSync(dir, { recursive: true });
  writeFileSync(resolve(dir, "benchmark.json"), JSON.stringify({
    provenance: fingerprint(), split, seeds, profiles, summary, rows,
  }, null, 2));
  expect(rows).toHaveLength(seeds.length * cases[0].length);
});
