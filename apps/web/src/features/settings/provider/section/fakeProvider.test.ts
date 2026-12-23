import { expect, it } from "vitest";
import { createDemo, demoReport, demoTransition } from "./fakeProvider";
import { catalogDocument, modelOffer, validateDraft } from "./providerDraft";
import { diagnostics } from "./providerMetrics";
const now = Date.parse("2026-08-10T00:00:00Z");
const hour = 3600_000;
const initial = createDemo(now);
const model = initial.catalog.models[0].id;
const tier = (s = initial) => demoReport(s, s.catalog.models[0]).tiers[0];
const change = {
	model,
	tier: "standard",
	before: tier().rates!,
	after: { input: 1, output: 3, cache: 0 },
	version: initial.catalog.source.catalog_version,
};
const schedule = { kind: "schedule" as const, change: { ...change, at: now + hour, until: now + 2 * hour } };
const advance = (state = initial) => demoTransition(state, { kind: "advance" });

it("runs a temporary promotion locally and restores exact rates", () => {
	const queued = demoTransition(initial, schedule);
	expect(() => demoTransition(queued, schedule)).toThrow();
	expect(tier(advance(demoTransition(queued, { kind: "cancel", id: queued.schedules[0].id }))).rates).toEqual(
		change.before,
	);
	const active = advance(queued);
	expect(tier(active).rates).toEqual(change.after);
	const restored = demoTransition(active, { kind: "restore", id: active.schedules[0].id });
	expect(tier(restored).rates).toEqual(change.before);
	expect(restored.schedules[0].status).toBe("applied");
	expect(() => demoTransition(restored, { kind: "restore", id: active.schedules[0].id })).toThrow();
	expect(tier(advance(active)).rates).toEqual(change.before);
	expect(tier().rates).toEqual(change.before);
	expect(() => demoTransition(active, { kind: "publish", change })).toThrow();
	const edited = demoTransition(active, { kind: "catalog", models: active.catalog.models });
	expect(advance(edited).schedules[0].status).toBe("restoreFailed");
});
it("keeps experiments separate from pricing and stops a rollout on incidents or edits", () => {
	const running = demoTransition(initial, {
		kind: "experiment",
		edit: { model, revision: "new", pct: 5, action: "start" },
	});
	expect(running.experiments[model].b.streams).toBeGreaterThan(0);
	const incident = demoTransition(running, { kind: "incident" });
	expect(incident.experiments[model].status).toBe("safety");
	expect(diagnostics(tier(incident)).recent.success).toBeLessThan(0.9);
	expect(demoTransition(running, { kind: "publish", change }).experiments[model].status).toBe("repriced");
	expect(demoTransition(incident, { kind: "reset" }).experiments).toEqual({});
});
it("only values measured token counts with available cache evidence", () => {
	const row = { ...tier(), inputTokens: 1e6, outputTokens: 2e6, cachedTokens: null };
	expect(diagnostics(row).value).toBe(9.5625);
	expect(diagnostics({ ...row, cachePct1h: null }).value).toBeNull();
	expect(diagnostics({ ...row, inputTokens: null }).value).toBeNull();
	expect(diagnostics(row).peers.speed).toBe(77.5);
});
it("validates new namespaces, duplicates and preserves v1.2 tier policy", () => {
	const copy = modelOffer("lab/model", "model", { input: 1e-9, output: 0, cache: null });
	expect(validateDraft(copy, [], "other", false)).toContain("invalidModel");
	expect(validateDraft(copy, [copy], "other", true)).toContain("duplicate");
	expect(validateDraft(copy, [], "other", true)).toEqual([]);
	const service_tiers = [{ ...initial.catalog.models[0].service_tiers![0], data_policy: null }];
	expect(catalogDocument([{ ...copy, service_tiers }])).toMatchObject({
		schema_version: "1.2",
		data: [{ service_tiers }],
	});
	expect(catalogDocument([copy], "1.2").schema_version).toBe("1.2");
});

it("stages a session-only offer for any model without duplicating the demo catalogue", () => {
	const id = "lab/model+variant:fast";
	const initial = createDemo(Date.now(), id);
	const again = demoTransition(initial, { kind: "simulate", model: id });
	expect(again.catalog.models.filter(row => row.id === id)).toHaveLength(1);
	expect(again.catalog.model_states[id].route_projection_status).toBe("enabled");
	expect(demoTransition(again, { kind: "reset" }).catalog.models.some(row => row.id === id)).toBe(false);
});
