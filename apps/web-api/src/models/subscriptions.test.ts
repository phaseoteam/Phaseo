import { afterEach, describe, expect, it, vi } from "vitest";
import { fetchRelatedPlans, fetchSubscriptionCatalogue, fetchSubscriptionPlansForModels, mergeOrderedPlanLists, sharedSubscriptionCatalogue, subscriptionPayload } from "./subscriptions";

afterEach(() => vi.unstubAllGlobals());

describe("structured subscription payload", () => {
	it("preserves offer identity, composite charges, allowances and model access", () => {
		const row = { plan_uuid: "plan", plan_id: "team", offers: [{ offer_uuid: "offer", billing_interval: "month", billing_interval_count: 1,
			currency: "USD", minimum_seats: 2, components: [
				{ component_key: "base", pricing_type: "fixed", amount: 80, charge_basis: "account" },
				{ component_key: "seat", pricing_type: "fixed", amount: 40, charge_basis: "seat" },
			] }], allowances: [{ allowance_key: "points", quantity: 1000 }], models: [{ model_id: "model", access_mode: "conditional", mapping_status: "example", conditions: "Admin enabled" }] };
		const plan = subscriptionPayload(row, "model");
		expect(plan.prices).toMatchObject([{ offer_uuid: "offer", price: 80, minimum_seats: 2, components: row.offers[0].components }]);
		expect(plan.allowances).toEqual(row.allowances);
		expect(plan.model_info).toMatchObject({ access_mode: "conditional", mapping_status: "example", conditions: "Admin enabled" });
	});
	it.each(["custom", "usage_based", "unknown"])("keeps %s amounts unknown instead of treating them as free", (pricingType) => {
		const result = subscriptionPayload({ offers: [{ currency: "USD", components: [{ component_key: "base", pricing_type: pricingType, amount: null }] }] });
		expect(result.prices[0].price).toBeNull();
		expect(result.prices[0].pricing_type).toBe(pricingType);
	});
	it("keeps quarterly and annual offers distinct", () => {
		const plan = subscriptionPayload({ offers: [
			{ offer_uuid: "quarter", billing_interval: "month", billing_interval_count: 3, components: [] },
			{ offer_uuid: "year", billing_interval: "year", billing_interval_count: 1, components: [] },
		] });
		expect(plan.prices.map((price: { frequency: string }) => price.frequency)).toEqual(["quarterly", "yearly"]);
	});
});

describe("subscription plans for selected models", () => {
	const plan = (id: string) => ({ plan_uuid: id });

	it("keeps each model's catalogue order when the lists overlap", () => {
		// Catalogue order is a, b, c, d. One model has a, c, d; the other b, c.
		const merged = mergeOrderedPlanLists([[plan("a"), plan("c"), plan("d")], [plan("b"), plan("c")]]).map((row) => row.plan_uuid);
		expect(merged).toHaveLength(4);
		expect(merged.indexOf("a")).toBeLessThan(merged.indexOf("c"));
		expect(merged.indexOf("b")).toBeLessThan(merged.indexOf("c"));
		expect(merged.indexOf("c")).toBeLessThan(merged.indexOf("d"));
	});

	it("keeps all plans when two catalogue versions disagree about their order", () => {
		const merged = mergeOrderedPlanLists([
			[plan("a"), plan("b"), plan("c")],
			[plan("b"), plan("a")],
			[plan("d")],
		]);
		expect(merged.map(row => row.plan_uuid)).toEqual(["a", "b", "c", "d"]);
	});

	it("reads only the selected models' plans", async () => {
		const rpc = vi.fn(async (name: string, args: { p_model_slug: string | null }) => ({
			data: name !== "get_v2_subscription_catalogue" ? [] : args.p_model_slug === "one"
				? [{ plan_uuid: "shared", models: [] }, { plan_uuid: "only-one", models: [] }]
				: [{ plan_uuid: "shared", models: [] }],
			error: null,
		}));
		const plans = await fetchSubscriptionPlansForModels({ rpc } as never, ["one", "two"]);
		expect(rpc.mock.calls.filter(([name]) => name === "get_v2_subscription_catalogue").map(([, args]) => args.p_model_slug)).toEqual(["one", "two"]);
		expect(plans.map((row) => row.plan_uuid)).toEqual(["shared", "only-one"]);
	});
});

describe("subscription usage", () => {
	const catalogue = [{ plan_uuid: "max", plan_id: "max", offers: [] }, { plan_uuid: "pro", plan_id: "pro", offers: [] }];

	it("attaches each plan's measured usage with numbers as numbers", async () => {
		const rpc = vi.fn(async (name: string) => name === "get_v2_subscription_catalogue"
			? { data: catalogue, error: null }
			: { data: [{ plan_uuid: "max", model_slug: "lab/model", model_name: "Model", scenario: "standard", monthly_tokens: "31500000000", effective_usd_per_mtok: "0.006349", share_of_api_price: null }], error: null });
		const plans = await fetchSubscriptionCatalogue({ rpc } as never, "max");
		expect(rpc).toHaveBeenCalledWith("get_v2_subscription_model_usage", { p_model_slug: null, p_plan_id: "max" });
		expect(plans[0].usage).toMatchObject([{ model_slug: "lab/model", model_name: "Model", monthly_tokens: 31_500_000_000, effective_usd_per_mtok: 0.006349, share_of_api_price: null }]);
		expect(plans[1].usage).toEqual([]);
	});

	it("still returns plans when usage cannot be read", async () => {
		const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
		const rpc = vi.fn(async (name: string) => name === "get_v2_subscription_catalogue"
			? { data: catalogue, error: null }
			: { data: null, error: { message: "function does not exist" } });
		const plans = await fetchSubscriptionCatalogue({ rpc } as never);
		expect(plans.map((plan) => plan.usage)).toEqual([[], []]);
		warn.mockRestore();
	});
});

describe("related plans", () => {
	it("returns the lab's plans cheapest first with database monthly prices and standard usage", async () => {
		// Plan rows carry no price; prices come from the database's per-plan monthly prices.
		const planRows = [
			{ plan_uuid: "ultra", plan_id: "ultra", name: "Ultra" },
			{ plan_uuid: "pro", plan_id: "pro", name: "Pro" },
			{ plan_uuid: "ent", plan_id: "ent", name: "Enterprise" },
		];
		const query: Record<string, unknown> = { select: () => query, eq: () => query, lte: () => query, or: async () => ({ data: planRows, error: null }) };
		const prices = [{ plan_uuid: "ultra", monthly_price_usd: "200", account_usd: "200", seat_usd: "0" }, { plan_uuid: "pro", monthly_price_usd: "25", account_usd: "0", seat_usd: "25" }];
		// The usage call filters by lab in the database; the mock records that filter.
		const usageFilter = vi.fn();
		const rpc = vi.fn((name: string) => {
			const result = Promise.resolve(name === "get_v2_subscription_monthly_price_details" ? { data: prices, error: null } : { data: usageRows, error: null });
			return Object.assign(result, { eq: (column: string, value: string) => { usageFilter(column, value); return result; } });
		});
		const usageRows = [
			{ plan_uuid: "pro", lab_slug: "lab", model_slug: "lab/a", scenario: "standard", monthly_tokens: "1000" },
			{ plan_uuid: "pro", lab_slug: "lab", model_slug: "lab/a", scenario: "off_peak", monthly_tokens: "2000" },
			{ plan_uuid: "other", lab_slug: "other-lab", model_slug: "x/y", scenario: "standard", monthly_tokens: "5" },
		];
		const client = { from: () => query, rpc };
		const related = await fetchRelatedPlans(client as never, { organisation_id: "lab" });
		expect(related.map((plan) => [plan.plan_id, plan.monthly_price_usd, plan.account_price_usd, plan.seat_price_usd, plan.usage.length])).toEqual([["pro", 25, 0, 25, 1], ["ultra", 200, 200, 0, 0], ["ent", null, null, null, 0]]);
		expect(rpc).toHaveBeenCalledWith("get_v2_subscription_monthly_price_details", { p_lab_slug: "lab" });
		expect(usageFilter).toHaveBeenCalledWith("lab_slug", "lab");
	});
});

describe("shared subscription catalogue", () => {
	const env = { ENV: "development" as const, SUPABASE_URL: "https://example.supabase.co", SUPABASE_SERVICE_ROLE_KEY: "key" };

	it("serves a catalogue without usage when usage fails, but never keeps it under the digest", async () => {
		const store = new Map<string, string>();
		vi.stubGlobal("caches", { default: {
			match: async (key: string) => store.has(key) ? new Response(store.get(key)) : undefined,
			put: async (key: string, response: Response) => { store.set(key, await response.text()); },
		} });
		let usageUp = false;
		let catalogueReads = 0;
		vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
			const url = String(input);
			if (url.includes("/rpc/get_public_read_revision")) return Response.json("d".repeat(32));
			if (url.includes("/rpc/get_v2_subscription_model_usage")) return usageUp
				? Response.json([{ plan_uuid: "plan", model_slug: "lab/model", scenario: "standard", monthly_tokens: 1000 }])
				: Response.json({ message: "down" }, { status: 500 });
			catalogueReads += 1;
			return Response.json([{ plan_uuid: "plan", plan_id: "pro", offers: [], models: [] }]);
		}));

		expect((await sharedSubscriptionCatalogue(env, undefined, "lab/model"))[0].usage).toEqual([]);
		expect([...store.keys()].some((key) => key.includes("/digest-payload/"))).toBe(false);

		usageUp = true;
		expect((await sharedSubscriptionCatalogue(env, undefined, "lab/model"))[0].usage).toEqual([expect.objectContaining({ monthly_tokens: 1000 })]);
		expect((await sharedSubscriptionCatalogue(env, undefined, "lab/model"))[0].usage).toHaveLength(1);
		expect(catalogueReads).toBe(2);
	});
});
