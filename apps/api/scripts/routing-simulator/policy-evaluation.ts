import { Aggregate } from "./aggregate";
import { incident, recovery } from "./policy-scenarios";
import type { Distribution, Scenario } from "./schema";
import type { Simulation } from "./simulator";

type Provider = Scenario["providers"][number];
export const profiles = { speed: 0, balanced: 1_000_000, budget: 3_000_000 };
const failurePenaltyMs = 30000;

function average(value: Distribution) {
  if (typeof value === "number") return value;
  if (value.kind === "uniform") return (value.min + value.max) / 2;
  throw new Error("Expected loss needs a mean for this distribution");
}

// Prices persist across phase changes, even when a later phase changes only speed.
function state(provider: Provider, at: number) {
  const phases = provider.phases.filter(phase => phase.atMs <= at);
  const b = phases.at(-1)!.behavior;
  const input = phases.findLast(p => p.inputUsdPerMillion !== undefined)?.inputUsdPerMillion ?? provider.inputUsdPerMillion;
  const output = phases.findLast(p => p.outputUsdPerMillion !== undefined)?.outputUsdPerMillion ?? provider.outputUsdPerMillion;
  const usd = ((b.inputTokens + b.cachedReadTokens) * input + b.outputTokens * output) / 1e6;
  return { id: provider.id, b, usd };
}

type Option = { id: string; loss: number; retry: number };

// Freeze conditions at admission. For independent outcomes, swapping adjacent
// choices i,j changes expected loss by Li*(1-rj) - Lj*(1-ri). Sorting by
// L/(1-r) therefore minimizes expected loss over all retry permutations.
export function reference(options: Option[]) {
  const priority = (o: Option) => o.retry === 1 ? Infinity : o.loss / (1 - o.retry);
  const order = [...options].sort((a, b) => priority(a) - priority(b));
  const cost = (routes: Option[]) => routes.reduceRight((tail, o) => o.loss + o.retry * tail, failurePenaltyMs);
  const best = cost(order);
  const gaps = new Map(order.map(o => [o.id, Math.max(0, cost([o, ...order.filter(x => x !== o)]) - best)]));
  return { best, gaps };
}

function oracle(providers: Provider[], at: number, msPerDollar: number) {
  const options = providers.map(p => {
    const { id, b, usd } = state(p, at);
    const terminal = b.midStreamError || b.aborted;
    const success = average(b.latencyMs) * 2 + average(b.generationMs) + usd * msPerDollar;
    const broken = average(b.latencyMs) + average(b.generationMs) + failurePenaltyMs;
    const rejection = average(b.failureDurationMs) + (terminal ? failurePenaltyMs : 0);
    return { id, retry: terminal ? 0 : b.failureRate,
      loss: b.failureRate * rejection + (1 - b.failureRate) * (terminal ? broken : success) };
  });
  return reference(options);
}

export function evaluate(run: Simulation) {
  const { scenario, requests } = run;
  if (requests.length !== run.aggregates.summary.requests) throw new Error("Must retain all requests");
  const eligible = scenario.providers.filter(p => p.candidate.providerRoutingStatus !== "disabled");
  // A change in policy also changes queue occupancy. An independent oracle is
  // invalid in those cases. Still measure actual retries, costs and latency.
  const comparable = !eligible.some(p => p.phases.some(f => f.behavior.capacity !== undefined));
  const phases = [...new Set(eligible.flatMap(p => p.phases.map(f => f.atMs)))].sort((a, b) => a - b);
  const references = comparable ? phases.map(at => ({
    speed: oracle(eligible, at, profiles.speed), balanced: oracle(eligible, at, profiles.balanced),
    budget: oracle(eligible, at, profiles.budget),
  })) : [];
  const measured = requests.filter(r => r.atMs >= incident);
  const summary = new Aggregate();
  const afterRecovery = new Aggregate();
  const bins = Array.from({ length: (scenario.durationMs - incident) / 15000 }, () => new Aggregate());
  let spend = 0, wait = 0, firstToken = 0, latency = 0, noAdmission = 0, firstFailures = 0;
  let comparisons = 0, optimal = 0, referenceMs = 0;
  const gaps = { speed: 0, balanced: 0, budget: 0 };
  for (const request of measured) {
    summary.add(request);
    if (request.atMs >= recovery) afterRecovery.add(request);
    bins[Math.floor((request.atMs - incident) / 15000)].add(request);
    wait += request.endMs - request.atMs;
    const admitted = request.attempts.filter(a => a.admission !== "blocked");
    if (admitted.some(a => !eligible.some(p => p.id === a.provider))) throw new Error("Ineligible provider received traffic");
    const first = admitted[0];
    if (!first) noAdmission++;
    if (first?.healthImpact === "failure") firstFailures++;
    if (request.success) {
      const final = admitted.at(-1)!;
      spend += state(eligible.find(p => p.id === final.provider)!, final.atMs).usd;
      if (final.latencyMs === undefined) throw new Error("Missing successful provider timing");
      latency += final.latencyMs;
      firstToken += final.atMs - request.atMs + final.latencyMs;
    }
    if (!comparable) continue;
    const ref = references[phases.findLastIndex(at => at <= request.atMs)];
    comparisons++;
    referenceMs += ref.balanced.best;
    // A blocked request has no first choice. Count its terminal penalty against
    // the best route instead of silently dropping it from the comparison.
    for (const name of ["speed", "balanced", "budget"] as const) {
      gaps[name] += first ? ref[name].gaps.get(first.provider)! : Math.max(0, failurePenaltyMs - ref[name].best);
    }
    if (first && ref.balanced.gaps.get(first.provider)! < 1e-6) optimal++;
  }
  const n = measured.length;
  if (!n) throw new Error("No scored traffic");
  const values = summary.result();
  return {
    ...values, noAdmission, firstFailures, recoverySuccess: afterRecovery.result().successRate,
    meanMs: wait / n, meanSuccessTtftMs: summary.successes ? firstToken / summary.successes : null,
    usdPer1000: 1000 * spend / n,
    lossMs: (wait + latency + profiles.balanced * spend + failurePenaltyMs * (n - summary.successes)) / n,
    reference: comparisons ? { comparisons, optimalShare: optimal / comparisons, bestMs: referenceMs / comparisons,
      balancedGapMs: gaps.balanced / comparisons, speedGapMs: gaps.speed / comparisons, budgetGapMs: gaps.budget / comparisons } : null,
    windows: bins.map((bin, i) => ({ fromMs: incident + i * 15000, recovering: incident + i * 15000 >= recovery, ...bin.result() })),
  };
}
