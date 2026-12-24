// Offline, fixed-history policy diagnostic. Never replay payloads to a provider.
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { resolve } from "node:path";
import { test, vi, expect } from "vitest";
import { z } from "zod";
import { installClock } from "./clock";
import { Experiment, features } from "./experiments";
import { random } from "./events";
import { scenarioSchema } from "./schema";
import { candidatesFor, EPOCH } from "./simulator";
import { ageHealth, emptyHealth, reduceHealth, type HealthEvidence } from "../../src/pipeline/execute/health-evidence";
import { adaptiveHealth, providerPerformance } from "../../src/pipeline/execute/routing-cost";
import { routeProviders } from "../../src/pipeline/execute/routing";
import { networkAttempts } from "./network-guard";

const endpoint = "chat.completions", model = "sim/model";
const health: Record<string, HealthEvidence> = {};
let omitPoolPrior = false;
vi.mock("../../src/pipeline/execute/routing-cost", async importOriginal => {
  const actual = await importOriginal<typeof import("../../src/pipeline/execute/routing-cost")>();
  return { ...actual, adaptiveHealth: (pool: HealthEvidence[], now: number) =>
    actual.adaptiveHealth(omitPoolPrior ? [] : pool, now) };
});
vi.mock("../../src/pipeline/execute/health", async importOriginal => ({
  ...await importOriginal<typeof import("../../src/pipeline/execute/health")>(),
  readHealthManyOptimistic: () => health,
}));

const n = z.number().finite().nonnegative();
const optional = n.nullable();
const input = z.object({
  rates: z.array(z.object({ input_text_tokens: n.optional(), output_text_tokens: n.optional(),
    cached_read_text_tokens: n.optional() }).strict()),
  // Relative completion, provider index, success, provider TTFT, provider elapsed,
  // gateway elapsed, input, output, billed nanos, attempts, speed, cached tokens.
  rows: z.array(z.tuple([n, n.int(), z.union([z.literal(0), z.literal(1)]), optional, optional,
    optional, optional, optional, optional, optional, optional, optional])),
}).strict();
type Data = z.infer<typeof input>;
type Sample = ReturnType<typeof samples>[number];
function samples(data: Data) {
  return data.rows.flatMap(([at, provider, ok, ttft, elapsed, total, prompt, output, nanos, , , cached]) => {
    if (!ok || !ttft || !total || !elapsed || elapsed <= ttft || total < elapsed || !prompt || !output || nanos == null) return [];
    const rate = data.rates[provider];
    if (rate.input_text_tokens == null || rate.output_text_tokens == null) return [];
    return [{ at, start: at - total, provider: "p" + provider, ttft, elapsed, prompt, output, nanos, cached: cached ?? 0 }];
  }).sort((a,b) => a.start - b.start);
}

// Match without replacement and keep the outcomes out of the policy inputs.
// Length matching is retrospective. The chosen output length is not a client cap.
function pairs(rows: Sample[], span: number, ratio: number) {
  const used = new Set<Sample>();
  const matches: [Sample, Sample][] = [];
  for (let i = 0; i < rows.length; i++) {
    const a = rows[i];
    if (used.has(a)) continue;
    for (let j = i + 1; j < rows.length; j++) {
      const b = rows[j];
      if (b.start - a.start > span) break;
      if (a.provider === b.provider || used.has(b) || Boolean(a.cached) !== Boolean(b.cached)) continue;
      if (Math.max(a.prompt/b.prompt, b.prompt/a.prompt, a.output/b.output, b.output/a.output) > ratio) continue;
      used.add(a); used.add(b);
      matches.push([a,b]);
      break;
    }
  }
  return matches;
}

const mean = (xs: number[]) => xs.reduce((a,b) => a+b,0)/xs.length;
function interval(values: number[], hours: number[]) {
  const groups = new Map<number, number[]>();
  hours.forEach((h,i) => { if (!groups.has(h)) groups.set(h, []); groups.get(h)!.push(values[i]); });
  const buckets = [...groups.values()].map(v => [mean(v)*v.length,v.length]);
  const rand = random(217);
  const draws = Array.from({ length: 2000 }, () => {
    let sum = 0, count = 0;
    for (let i = 0; i < buckets.length; i++) {
      const [s,n] = buckets[Math.floor(rand()*buckets.length)];
      sum += s; count += n;
    }
    return sum/count;
  }).sort((a,b) => a-b);
  return { average: mean(values), low: draws[49], high: draws[1949], hours: buckets.length };
}

function successEvent(r: Sample, id: number) {
  return { id: String(id), provider: r.provider, model, endpoint,
    observedAt: EPOCH + r.at, startedAt: EPOCH + r.start, ok: true, limited: false, probe: false,
    latencyMs: r.ttft, tps: 1000*r.output/r.elapsed, tokens: { prompt:r.prompt, output:r.output, cached:r.cached } } as const;
}

// Direct forecast accuracy on the provider that was actually observed. Use
// only prior completions, including when several streams overlap.
function forecast(data: Data) {
  const rows = samples(data);
  const timeline = [...rows].sort((a,b) => a.at-b.at);
  let index = 0;
  const states: Record<string, HealthEvidence> = {};
  const errors = [];
  for (const row of rows) {
    while (index < timeline.length && timeline[index].at < row.start) {
      const r = timeline[index++];
      states[r.provider] = reduceHealth(states[r.provider],successEvent(r,index));
    }
    if (!states[row.provider]) continue;
    const now = EPOCH + row.start;
    const actual = ageHealth(states[row.provider],now);
    const adapted = adaptiveHealth(Object.values(states), now)(actual);
    const fast = adaptiveHealth([],now)(actual);
    const error = (h: typeof actual) => [Math.abs(h.lat_ewma_60s - row.ttft),
      Math.abs(h.tp_ewma_60s - 1000 * row.output / row.elapsed)];
    errors.push({ age:now - actual.last_success_ms!, v9:error(actual), v10:error(adapted), fast:error(fast),
      v11:error(providerPerformance(actual)) });
  }
  return [false,true].map(stale => {
    const group = errors.filter(e => (e.age >= 60000) === stale);
    return { stale, n:group.length, mae:Object.fromEntries((["v9","v10","fast","v11"] as const).map(k =>
      [k, { ttft:mean(group.map(e=>e[k][0])), tps:mean(group.map(e=>e[k][1])) }])) };
  });
}

// Counterfactual exposure is unknown. Check when the real failure sequence
// would first trip a circuit. Never treat later attempts as confirmed probes.
function firstTrips(data: Data) {
  const states: Record<string, HealthEvidence> = {};
  const first = new Map<string, number>();
  let failures = 0;
  for (const [at,id,ok,ttft,elapsed,total] of [...data.rows].sort((a,b)=>a[0]-b[0])) {
    const provider = "p" + id;
    if (!ok) failures++;
    if (first.has(provider)) continue;
    const state = reduceHealth(states[provider], { id:String(at), provider, model, endpoint,
      observedAt:EPOCH+at, startedAt:EPOCH+at-(total ?? elapsed ?? 0), ok:Boolean(ok),
      probe:false, limited:false, latencyMs:ttft ?? elapsed ?? 0, tps:null });
    states[provider] = state;
    if (state.breaker === "open") first.set(provider,state.observations);
  }
  return { requests:data.rows.length, failures, providers:Object.keys(states).length,
    observationsAtFirstTrip:[...first.values()], failedOnTrippingRoutes:data.rows.filter(r=>!r[2] && first.has("p"+r[1])).length };
}

async function replay(data: Data, span: number, ratio: number) {
  const rows = samples(data);
  const matched = pairs(rows,span,ratio);
  const timeline = [...rows].sort((a,b) => a.at-b.at);
  const scenario = scenarioSchema.parse({ name: "historical", durationMs: 1, context: { endpoint, model },
    traffic: [{ untilMs: 1, rps: 1 }], providers: data.rates.map((rate,i) => ({ id: "p"+i,
      inputUsdPerMillion: rate.input_text_tokens, outputUsdPerMillion: rate.output_text_tokens,
      phases: [{ atMs: 0, behavior: {} }] })) });
  const candidates = new Map(candidatesFor(scenario).map((c,i) => {
    const cached = data.rates[i].cached_read_text_tokens;
    if (cached != null) c.pricingCard!.rules.push({ ...c.pricingCard!.rules[0], meter: "cached_read_text_tokens", price_per_unit: String(cached) });
    health[c.providerId] = emptyHealth(endpoint,model,c.providerId);
    return [c.providerId,c] as const;
  }));
  const policies = {
    change: new Experiment(["change"]), explore: new Experiment(["explore"]),
    stack: new Experiment([...features, "preferHeadroom"]),
  };
  const picks: Record<string, number[]> = { v9: [], v10: [], v11: [], fast: [], change: [], explore: [], stack: [] };
  const clock = installClock(EPOCH);
  let cursor = 0;
  try {
    for (const [a,b] of matched) {
      clock.set(EPOCH + a.start);
      while (cursor < timeline.length && timeline[cursor].at < a.start) {
        const r = timeline[cursor++];
        const h = health[r.provider];
        health[r.provider] = reduceHealth(h, successEvent(r,cursor));
        for (const policy of Object.values(policies)) policy.observe({ id:r.provider, now:r.at, started:r.start, success:true,
          limited:false, latency:r.ttft, generation:r.elapsed-r.ttft, output:r.output, concurrent:0 });
      }
      const counts: Record<string, number> = { v9:0, v10:0, v11:0, fast:0, change:0, explore:0, stack:0 };
      // Average paired draws within a match. Draws are not independent observations.
      for (let k = 0; k < 12; k++) {
        const requestId = "test-" + a.start + "-" + k;
        const pool = (k % 2 ? [a,b] : [b,a]).map(r => candidates.get(r.provider)!);
        for (const version of ["v9","v10","v11","fast"]) {
          omitPoolPrior = version === "fast";
          const base = omitPoolPrior ? "v10" : version;
          process.env.ROUTING_SIM_ALGORITHM = base;
          const result = await routeProviders(pool, { endpoint, model, workspaceId:"sim", requestId, body:{stream:true} });
          if (result.diagnostics.algorithm.version !== "routing-cost-" + base || result.ranked.length !== 2) throw new Error("Unexpected routing pool");
          const ranked = result.ranked;
          counts[version] += Number(ranked[0].candidate.providerId === a.provider);
          if (version === "v10") for (const [name,policy] of Object.entries(policies)) {
            counts[name] += Number(policy.rank(ranked,a.start,requestId,{})[0].candidate.providerId === a.provider);
          }
        }
      }
      for (const name of Object.keys(picks)) picks[name].push(counts[name]/12);
    }
  } finally { clock.restore(); omitPoolPrior = false; }
  const hours = matched.map(([a]) => Math.floor(a.start / 3600000));
  const loss = (r:Sample) => r.elapsed + r.ttft + r.nanos/1000;
  const results = Object.fromEntries(Object.entries(picks).map(([name,p]) => {
    function metric(f: (r:Sample)=>number) {
      return mean(matched.map(([a,b],i) => p[i]*f(a)+(1-p[i])*f(b)));
    }
    const delta = matched.map(([a,b],i) => (p[i]-picks.v10[i])*(loss(a)-loss(b)));
    const vsV9 = matched.map(([a,b],i) => (p[i]-picks.v9[i])*(loss(a)-loss(b)));
    return [name, { loss: metric(loss), elapsed: metric(r=>r.elapsed), ttft:metric(r=>r.ttft), usdPer1000:metric(r=>r.nanos/1e6),
      deltaVsV9:interval(vsV9,hours), deltaVsV10:interval(delta,hours), changedPairs:delta.filter(v=>v!==0).length }];
  }));
  return { span, ratio, usable:rows.length, pairs:matched.length, results };
}

test("historical matching requires distinct providers and comparable demand without reusing outcomes", () => {
  const base = { start: 1, at: 10, provider:"p0", prompt:100, output:100, nanos:10, ttft:1, elapsed:5, cached:0 };
  const other = { ...base, provider:"p1" };
  expect(pairs([base,{...base},{...other,output:151},other],100,1.5)).toEqual([[base,other]]);
  expect(pairs([base,{ ...other,start:102 }],100,1.5)).toHaveLength(0);
});

test("overlapping responses cannot supply a prediction until they complete", () => {
  const data: Data = { rates: [{input_text_tokens:1, output_text_tokens:2}], rows:[
    [1000,0,1,100,500,600,100,20,120,1,50,0],
    [1100,0,1,200,500,600,100,20,120,1,50,0],
    [2000,0,1,150,500,600,100,20,120,1,50,0],
  ] };
  const [fresh] = forecast(data);
  expect(fresh.n).toBe(1);
  expect(fresh.mae.v9.ttft).toBeLessThan(1);
});

test("a tripping route does not count unobserved retries as recoveries", () => {
  const data: Data = { rates:[{}], rows:Array.from({length:12}, (_,i) =>
    [i*1000,0,0,null,200,null,null,null,null,1,null,null]) };
  expect(firstTrips(data).observationsAtFirstTrip).toEqual([8]);
});

test.runIf(process.env.ROUTING_OBSERVATIONS)("chronological historical diagnostic", async () => {
  const data = input.parse(JSON.parse(readFileSync(process.env.ROUTING_OBSERVATIONS!,"utf8")));
  const previous = process.env.ROUTING_SIM_ALGORITHM;
  try {
    const reports = [];
    for (const [span,ratio] of [[120000,1.5],[60000,1.25],[300000,2]]) {
      const report = await replay(data,span,ratio);
      expect(report.pairs).toBeGreaterThan(0);
      reports.push(report);
    }
    expect(networkAttempts.length).toBe(0);
    const dir = resolve("scripts/routing-simulator/results/historical");
    mkdirSync(dir,{recursive:true});
    writeFileSync(resolve(dir,"matched-v11.json"),JSON.stringify({ reports, forecast:forecast(data), trips:firstTrips(data) },null,2));
  } finally {
    if (previous === undefined) delete process.env.ROUTING_SIM_ALGORITHM;
    else process.env.ROUTING_SIM_ALGORITHM = previous;
  }
},180000);
