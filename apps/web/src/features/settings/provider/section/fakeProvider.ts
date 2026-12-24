import { patchPrices } from "../../../../../../web-api/src/routes/account/provider-hub-price-patch";
import { createContext, useContext } from "react";
import type {
	ProviderManagedCatalog as Catalog,
	ProviderManagedCatalogModel as Model,
	ProviderRateLimit,
} from "@/features/settings/account/providers/actions";
import type { HubReport, ExperimentReport, ExperimentEdit, Tier, Rates } from "./providerSimulation";
import {
	demoSlug,
	modelOffer,
	services,
	type DemoState,
	type PriceEdit,
	type ScheduledPrice,
	type Service,
} from "./providerDraft";

const hour = 3600000;
export const fakeModels = [
	{ id: "lab/atlas", name: "Atlas", context: 131072, output: 8192, tokens: 82000000 },
	{ id: "lab/orbit", name: "Orbit", context: 65536, output: 4096, tokens: 47000000 },
	{ id: "lab/prism", name: "Prism", context: 32768, output: 8192, tokens: 35000000 },
	{ id: "lab/ember", name: "Ember", context: 131072, output: 16384, tokens: 21000000 },
];

export function createDemo(now = Date.now(), initialModel?: string | null): DemoState {
	const version = new Date(now).toISOString();
	const models = fakeModels.slice(0, 2).map(({ id, name }, index) => {
		const model = modelOffer(id, name.toLowerCase(), { input: index ? 1 : 2, output: 4, cache: 0.25 });
		model.availability = "ready";
		if (!index)
			model.service_tiers = [
				...services(model),
				{
					...services(model)[0],
					service_tier: "fast",
					provider_model_slug: "atlas-fast",
					pricing: modelOffer(id, "atlas-fast", { input: 3, output: 6, cache: 0.5 }).pricing,
				},
			];
		return model;
	});
	const catalog: Catalog = {
		provider: { provider_slug: demoSlug, name: "Fake Provider", status: "active" },
		permissions: { can_edit_description: false, can_edit_model_metadata: false },
		capability_options: {
			"text.generate": ["stream", "tools", "temperature", "response_format", "max_tokens"],
			"text.embed": ["dimensions"],
			batch: [],
		},
		catalog: { schema_version: "1.1", data: models },
		models,
		overrides: {},
		feed_models: [],
		activity: [],
		latest_run: null,
		model_states: Object.fromEntries(
			models.map((m) => [
				m.id,
				{
					decision: "approved",
					decision_reason: null,
					route_projection_status: "enabled",
					route_projection_error: null,
				},
			]),
		),
		rate_limits: { version, limits: [] },
		source: {
			management_mode: "managed",
			catalog_version: version,
			managed_updated_at: version,
			catalog_url: null,
			updated_at: version,
			last_success_at: version,
			last_error: null,
			last_polled_at: null,
		},
	};
	const state = { catalog, now, revision: 0, incident: false, experiments: {}, schedules: [], webhooks: 0 };
	return initialModel ? demoTransition(state, { kind: "simulate", model: initialModel }) : state;
}

function experiment(control: string, pct = 0, started: number | null = null, incident = false): ExperimentReport {
	function arm(n: number, b: boolean) {
		const failed = n ? (incident && b ? 5 : 1) : 0;
		return {
			sessions: n,
			assigned: n,
			completed: n,
			successes: n - failed,
			limited: failed,
			streams: Math.round(n * 0.84),
			cancelled: 0,
			ttft: n ? (b ? 184 : 265) : null,
			speed: n ? (b ? 110 : 82) : null,
			p95: n ? (b ? 3020 : 4200) : null,
		};
	}
	const n = started ? 10000 : 0;
	return {
		control,
		challenger: control + "-b",
		revision: String(started ?? "new"),
		started,
		pct: pct || null,
		status: !started ? "ready" : incident ? "safety" : "running",
		canPromote: !!started && !incident,
		a: arm(n - (n * pct) / 100, false),
		b: arm((n * pct) / 100, true),
	};
}

function textPrices(offer: Service): Rates | null {
	const read = (key: string) => {
		const price = offer.pricing.find((p) => p.meter_key === key);
		return price ? price.price_nanos / 1000 / price.unit_quantity : null;
	};
	const input = read("input_text_tokens"),
		output = read("output_text_tokens");
	return input == null || output == null ? null : { input, output, cache: read("cached_read_text_tokens") };
}

export function demoReport(state: DemoState, model: Model): HubReport {
	const end = Math.floor(state.now / hour) * hour;
	const tiers: Tier[] = services(model).map((offer) => {
		const active = (offer.availability ?? model.availability) === "ready";
		const speed = state.incident ? 27 : offer.service_tier === "fast" ? 130 : 82;
		const ttft = state.incident ? 850 : 265;
		const rates = textPrices(offer);
		const hours = Array.from({ length: 48 }, (_, i) => {
			const start = end - (48 - i) * hour;
			const outage = state.incident && i >= 42;
			const completed = !active ? 0 : Math.round((720 + Math.sin(i * 0.38) * 220 + i * 6) * (outage ? 0.22 : 1));
			const capacity = !active ? 0 : outage ? 112 : 4;
			return {
				start,
				completed,
				requests: completed + capacity,
				eligible: completed + capacity,
				succeeded: completed,
				unreachable: 0,
				errors: 0,
				limited: capacity,
				capacity,
			};
		});
		const completed = Math.round(hours.reduce((n, h) => n + h.completed, 0) * 1.5);
		return {
			tier: offer.service_tier,
			active,
			textActive: active,
			hours,
			completed,
			share: active ? (state.incident ? 0.14 : 0.38) : 0,
			ttft,
			speed,
			cachePct1h: 25,
			rates,
			mix: { prompt: 1600, output: 380 },
			signal: { ttft, speed, failure: state.incident ? 0.15 : 0.005, capacity: 0.004 },
			peers: [1, 2].map((i) => ({
				rates: { input: 1.3 + i * 0.5, output: 4 + i, cache: 0.4 },
				ttft: 300 + i * 30,
				speed: 70 + i * 5,
				failure: 0.01,
				capacity: 0.006,
			})),
			recent: active
				? {
						first: state.incident ? 172 : 425,
						firstOk: state.incident ? 108 : 422,
						retries: 75,
						retryOk: state.incident ? 35 : 74,
					}
				: null,
			poolSize: 3,
			demand: Math.round(completed / (state.incident ? 0.14 : 0.38)),
			inputTokens: completed * 1600,
			outputTokens: completed * 380,
			cachedTokens: completed * 400,
			p95: state.incident ? 2360 : 790,
		};
	});
	return {
		schedules: state.schedules,
		asOf: state.now + state.revision,
		end,
		tiers,
		publication: { remote: false, version: state.catalog.source.catalog_version },
		experiment: tiers.some((t) => t.active && t.tier === "standard")
			? (Object.hasOwn(state.experiments, model.id) ? state.experiments[model.id] : experiment(model.provider_model_slug))
			: undefined,
	};
}

export type DemoAction =
	| { kind: "simulate"; model: string }
	| { kind: "catalog"; models: Model[] }
	| { kind: "limits"; limits: ProviderRateLimit[] }
	| { kind: "publish"; change: PriceEdit }
	| { kind: "experiment"; edit: ExperimentEdit }
	| { kind: "schedule"; change: ScheduledPrice }
	| { kind: "cancel" | "restore"; id: string }
	| { kind: "advance" | "incident" | "reset" | "sync" | "webhook" };

export function demoTransition(prev: DemoState, action: DemoAction): DemoState {
	if (action.kind === "reset") return createDemo();
	if (action.kind === "simulate" && (!action.model.trim() || action.model.length > 500 || action.model === "__proto__"
		|| prev.catalog.models.some(m => m.id === action.model))) return prev;
	const next = structuredClone(prev);
	const catalog = next.catalog;
	const revision = String(++next.revision);
	const version = new Date(next.now + next.revision).toISOString();
	const stop = (model: string, status: "repriced" | "safety" | "reconfigured") => {
		const run = next.experiments[model];
		if (run && ["running", "promoted"].includes(run.status))
			Object.assign(run, { revision, status, canPromote: false });
	};
	function publish(change: PriceEdit) {
		if (change.version !== catalog.source.catalog_version) return false;
		const patched = patchPrices(catalog.catalog, change);
		if (!patched) return false;
		catalog.catalog = patched;
		catalog.models = patched.data;
		catalog.source.catalog_version = version;
		if (change.tier === "standard") stop(change.model, "repriced");
		return true;
	}
	switch (action.kind) {
		case "simulate": {
			const extra = modelOffer(action.model, "simulation", { input: 2, output: 4, cache: 0.25 });
			extra.availability = "ready";
			catalog.models.push(extra);
			catalog.catalog.data = catalog.models;
			catalog.source.catalog_version = version;
			break;
		}
		case "sync":
			if (next.incident) throw Error("offline");
			catalog.source.last_success_at = new Date(next.now).toISOString();
			break;
		case "webhook":
			next.webhooks++;
			break;
		case "catalog":
			catalog.models = structuredClone(action.models);
			for (const model of catalog.models) {
				const base = model.service_tiers?.find((t) => t.service_tier === "standard");
				if (base)
					Object.assign(model, {
						pricing: base.pricing,
						provider_model_slug: base.provider_model_slug,
						availability: base.availability ?? model.availability,
					});
			}
			catalog.catalog.data = catalog.models;
			catalog.source.catalog_version = version;
			for (const id of Object.keys(next.experiments)) stop(id, "reconfigured");
			break;
		case "limits":
			catalog.rate_limits = { limits: action.limits, version };
			break;
		case "incident":
			next.incident = !next.incident;
			if (next.incident) for (const id of Object.keys(next.experiments)) stop(id, "safety");
			break;
		case "publish":
			if (next.schedules.some((s) => ["scheduled", "restoring"].includes(s.status)) || !publish(action.change)) throw Error("stale");
			return next;
		case "experiment": {
			const edit = action.edit;
			const model = catalog.models.find((row) => row.id === edit.model)!;
			const run = Object.hasOwn(next.experiments, edit.model) ? next.experiments[edit.model] : experiment(model.provider_model_slug);
			if (
				(edit.action === "start" && ["running", "promoted"].includes(run.status)) ||
				run.revision !== edit.revision ||
				(edit.action === "promote" && !run.canPromote)
			)
				throw Error("stale");
			next.experiments[edit.model] =
				edit.action === "start"
					? { ...experiment(model.provider_model_slug, edit.pct, next.now, next.incident), revision }
					: { ...run, revision, status: edit.action === "stop" ? "stopped" : "promoted", canPromote: false };
			break;
		}
		case "schedule":
			if (
				action.change.version !== catalog.source.catalog_version ||
				!patchPrices(catalog.catalog, action.change) ||
				(action.change.until ?? action.change.at) > next.now + 366 * 86400000 ||
				action.change.at <= next.now ||
				(action.change.until != null && action.change.until <= action.change.at) ||
				next.schedules.some((s) => ["scheduled", "restoring"].includes(s.status))
			)
				throw Error("conflict");
			next.schedules.unshift({ ...action.change, id: revision, status: "scheduled" });
			next.schedules.splice(20);
			break;
		case "restore":
		case "cancel": {
			const job = next.schedules.find((s) => s.id === action.id);
			if (!job) throw Error("conflict");
			if (action.kind === "restore") {
				if (job.status !== "restoring" || !publish(job)) throw Error("conflict");
				job.at = next.now;
				job.status = "applied";
			} else {
				if (job.status !== "scheduled") throw Error("conflict");
				job.status = "cancelled";
			}
			break;
		}
		case "advance":
			next.now += hour;
			for (const row of next.schedules) {
				if (row.at > next.now || !["scheduled", "restoring"].includes(row.status)) continue;
				if ((row.status === "scheduled" && row.until && row.until <= next.now) || !publish(row))
					row.status = row.status === "restoring" ? "restoreFailed" : "failed";
				else if (row.until && row.status === "scheduled")
					Object.assign(row, { status: "restoring", version, at: row.until, after: row.before, before: row.after });
				else row.status = "applied";
			}
			for (const run of Object.values(next.experiments)) {
				if (run.status === "running" && run.started && next.now - run.started >= 168 * hour)
					Object.assign(run, { status: "expired", canPromote: false, revision });
			}
	}
	for (const model of catalog.models)
		catalog.model_states[model.id] = {
			decision: "approved",
			decision_reason: null,
			route_projection_status: model.availability === "ready" ? "enabled" : "not_projected",
			route_projection_error: null,
		};
	return next;
}

export const DemoContext = createContext<{ state: DemoState; apply: (action: DemoAction) => DemoState } | null>(null);
export const useDemo = () => useContext(DemoContext);
