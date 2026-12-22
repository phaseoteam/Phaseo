// Research policies only. These hooks run inside the offline simulator.
import type { HealthEvidence } from "../../src/pipeline/execute/health-evidence";
import type { RoutedCandidate } from "../../src/pipeline/execute/routing";
import { keyedSeed, random } from "./events";

export const features = ["recovery", "change", "context", "explore", "capacity"] as const;
export type Feature = typeof features[number] | "preferHeadroom";

// One-sided CUSUM on log response time. A single completion cannot trip it.
export class ChangeDetector {
  private baseline = 0;
  private sum = 0;
  private count = 0;
  private until = 0;
  private lastStart = -1;
  update(ms: number, started: number, now: number) {
    if (started < this.lastStart || ms <= 0) return;
    this.lastStart = started;
    if (this.count++ < 5) {
      this.baseline += (ms - this.baseline) / this.count;
      return;
    }
    const ratio = ms / this.baseline;
    this.sum = Math.max(0, Math.min(2, this.sum + Math.min(1, Math.log(ratio)) - 0.25));
    if (this.sum >= 1.4) this.until = now + 12000;
    if (ratio <= 1.15) this.until = 0;
    this.baseline += 0.04 * (ms - this.baseline);
  }
  slow(now: number) { return this.until > now; }
}

type Completion = {
  id: string; now: number; started: number; success: boolean; limited: boolean;
  latency: number; generation: number; output: number; cap?: number; concurrent: number;
};

// Bounded exploration based on the effective sample count and age of
// measurements. Cold routes already have an optimistic prior in v10.
export function exploreProbability(ageMs: number, successes: number) {
  if (ageMs < 15000) return 0;
  return 0.05 * Math.min(1, (ageMs - 15000) / 30000) / Math.sqrt(1 + Math.max(0, successes));
}

// Infer saturation only from recent rejections at similar concurrency.
// Validate against accepted calls to avoid confusing random 429s with a cap.
export class Capacity {
  private accepted = 0;
  private lastSuccess = -Infinity;
  private lastLimit = -Infinity;
  private previous = 0;
  private ceiling = Infinity;
  observe(load: number, success: boolean, limited: boolean, now: number) {
    if (success) {
      this.accepted = Math.max(load + 1, now - this.lastSuccess < 10000 ? this.accepted : 0);
      this.lastSuccess = now;
      if (load >= this.ceiling) this.ceiling = Infinity;
    }
    if (!limited || load < 2 || load < this.accepted || now - this.lastSuccess > 10000) return;
    if (now - this.lastLimit < 3000 && Math.abs(load - this.previous) <= 1) {
      this.ceiling = Math.max(this.accepted, Math.min(load, this.previous));
    }
    this.previous = load;
    this.lastLimit = now;
  }
  saturated(load: number, now: number) { return load >= this.ceiling && now - this.lastLimit < 8000; }
}

export class Experiment {
  private nextProbe = 0;
  private detectors = new Map<string, ChangeDetector>();
  private capacity = new Map<string, Capacity>();
  private predictions = new Map<string, { mean: number; samples: number; at: number }>();
  constructor(private enabled: readonly Feature[]) {}

  observe(event: Completion) {
    if (this.enabled.includes("capacity")) {
      const state = this.capacity.get(event.id) ?? new Capacity();
      state.observe(event.concurrent, event.success, event.limited, event.now);
      this.capacity.set(event.id, state);
    }
    if (this.enabled.includes("context") && event.success && event.cap) {
      const key = event.id + ":" + event.cap;
      const estimate = this.predictions.get(key);
      const wait = 2 * event.latency + event.generation;
      this.predictions.set(key, estimate && event.now - estimate.at < 60000
        ? { mean: 0.75 * estimate.mean + 0.25 * wait, samples: estimate.samples + 1, at: event.now }
        : { mean: wait, samples: 1, at: event.now });
    }
    if (this.enabled.includes("change") && event.success && event.output > 0) {
      const detector = this.detectors.get(event.id) ?? new ChangeDetector();
      detector.update(2 * event.latency + event.generation * 200 / event.output, event.started, event.now);
      this.detectors.set(event.id, detector);
    }
  }

  rank(routes: RoutedCandidate[], now: number, requestId: string, inflight: Record<string, number>, cap?: number) {
    const head = routes[0];
    if (routes.length < 2 || head.health.breaker !== "closed") return routes;
    const available = routes.filter(r => r.health.breaker === "closed" && r.score > 0);
    if (available.length < 2) return routes;
    let choice = head;
    if (cap && this.enabled.includes("context")) {
      const predicted = (r: RoutedCandidate) => {
        const estimate = this.predictions.get(r.candidate.providerId + ":" + cap);
        const cost = r.scoreTrace.routingCost;
        if (!estimate || estimate.samples < 3 || now - estimate.at > 60000 ||
            !cost || cost.effectivePrice === null || cost.successProbability < 0.98) return Infinity;
        return estimate.mean + 1e6 * cost.effectivePrice;
      };
      const current = predicted(choice);
      if (Number.isFinite(current) && random(keyedSeed("context:" + requestId))() < 0.9) {
        for (const route of available) {
          if (predicted(route) < Math.min(0.9 * current, predicted(choice))) choice = route;
        }
      }
    }
    const slow = (r: RoutedCandidate) => this.detectors.get(r.candidate.providerId)?.slow(now);
    if (slow(choice) && random(keyedSeed("change:" + requestId))() < 0.9) {
      choice = available.find(r => !slow(r)) ?? choice;
    }
    if (this.enabled.includes("explore")) {
      let probability = 0;
      let probe = choice;
      for (const route of available) {
        const h = route.health;
        if (route === choice || slow(route) || !h.last_success_ms ||
            Math.max(h.err_ewma_10s, h.err_ewma_60s) >= 0.1) continue;
        const p = exploreProbability(Date.now() - h.last_success_ms, h.rec_ok_ew_60s);
        if (p > probability) { probability = p; probe = route; }
      }
      if (random(keyedSeed("explore:" + requestId))() < probability) choice = probe;
    }
    if (this.enabled.includes("capacity")) {
      const full = (r: RoutedCandidate) => this.capacity.get(r.candidate.providerId)?.saturated(inflight[r.candidate.providerId], now);
      if (full(choice)) {
        const fallback = this.enabled.includes("preferHeadroom") ? available.find(r => !full(r)) : undefined;
        choice = available.find(r => !full(r) && !slow(r)) ?? fallback ?? choice;
      }
    }
    return choice === head ? routes : [choice, ...routes.filter(r => r !== choice)];
  }

  // Simulated coordinator policy: shorten the last route's backoff only on
  // opening/reopening a circuit when no healthy alternative remains.
  onBreaker(previous: HealthEvidence, next: HealthEvidence, pool: HealthEvidence[], now: number) {
    if (!this.enabled.includes("recovery") || next.breaker !== "open" ||
        next.breaker_attempts <= previous.breaker_attempts) return;
    if (pool.some(h => h.provider !== next.provider && h.breaker === "closed")) return;
    next.breaker_until_ms = Math.min(next.breaker_until_ms, now + 5000);
  }

  // One probe per second across the pool, including ordinary sampled probes.
  admit(normal: "blocked" | "probe" | "closed", until: number, allUnavailable: boolean, now: number) {
    if (!this.enabled.includes("recovery") || !allUnavailable || normal === "closed") return normal;
    if (now < until || now < this.nextProbe) return "blocked";
    this.nextProbe = now + 1000;
    return "probe";
  }
}
