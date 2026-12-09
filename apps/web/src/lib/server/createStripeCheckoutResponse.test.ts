// An API/CLI top-up request must never get two payable Checkout Sessions: repeated or concurrent
// clicks create the session with the same idempotency key and the same params, so Stripe returns
// the first session instead of a second one.

import { describe, it, expect, beforeAll, vi } from "vitest";
const WORKSPACE = "00000000-0000-4000-8000-000000000001";
const REQUEST = "00000000-0000-4000-8000-0000000000aa";

const sessions = { created: 0, params: [] as Array<Record<string, unknown>>, byKey: new Map<string, { params: string; id: string }>() };

vi.mock("@/lib/stripe", () => ({
	getStripe: () => ({
		checkout: {
			sessions: {
				// Stripe idempotency: same key + same params returns the same object; other params error.
				create: async (params: unknown, options?: { idempotencyKey?: string }) => {
					const serialized = JSON.stringify(params);
					const key = options?.idempotencyKey;
					const previous = key ? sessions.byKey.get(key) : undefined;
					if (previous) {
						if (previous.params !== serialized) throw Object.assign(new Error("Keys for idempotent requests can only be used with the same parameters"), { type: "StripeIdempotencyError" });
						return { id: previous.id, url: `https://checkout.stripe.com/c/pay/${previous.id}` };
					}
					sessions.created += 1;
					sessions.params.push(params as Record<string, unknown>);
					const id = `cs_test_${sessions.created}`;
					if (key) sessions.byKey.set(key, { params: serialized, id });
					return { id, url: `https://checkout.stripe.com/c/pay/${id}` };
				},
			},
		},
	}),
}));
const stripeCustomerOptions: Array<Record<string, unknown>> = [];
let workspaceRestricted = false;
vi.mock("@/lib/server/activeTeamStripe", () => ({
	requireActiveWorkspaceStripeCustomer: async (options: Record<string, unknown>) => {
		stripeCustomerOptions.push(options);
		if (options.refuseRestricted && workspaceRestricted) throw new Error("workspace_restricted");
		return { workspaceId: WORKSPACE, customerId: "cus_1", userId: "user_1", userEmail: null, userDisplayName: null };
	},
}));
vi.mock("@/utils/supabase/admin", () => ({
	createAdminClient: () => ({
		rpc: async () => ({ data: true, error: null }),
		from: () => ({ update: () => ({ eq: async () => ({ error: null }) }) }),
	}),
}));
// The purchase risk score: lets purchases through unless a test says otherwise.
const risk = { next: { ok: true, assessmentId: null } as unknown, calls: [] as Array<Record<string, unknown>> };
vi.mock("@/lib/server/purchaseRisk/assess", () => ({
	assessPurchase: async (args: Record<string, unknown>) => {
		risk.calls.push(args);
		return risk.next;
	},
}));
vi.mock("@/utils/supabase/server", () => ({ createClient: async () => ({}) }));
// "Confirm it's you" before card changes: off unless a test says otherwise.
const cardStepUp = { required: null as unknown, calls: [] as Array<Record<string, unknown>> };
vi.mock("@/lib/server/stepUp/actionStepUp", () => ({
	checkActionStepUp: async (args: Record<string, unknown>) => {
		cardStepUp.calls.push(args);
		return cardStepUp.required;
	},
}));
vi.mock("@/lib/automations/resend-events", () => ({ deriveFirstName: () => "", sendCheckoutStartedEvent: async () => undefined }));
vi.mock("@/lib/automations/billingDiscord", () => ({ sendBillingDiscordWebhook: async () => undefined }));

import { createStripeCheckoutResponse } from "@/lib/server/createStripeCheckoutResponse";
import { resolveCheckoutLanguage } from "@/lib/server/checkoutLanguage";

describe("createStripeCheckoutResponse for API/CLI top-up requests", () => {
	beforeAll(() => {
		process.env.PUBLIC_WEBSITE_URL = "https://phaseo.app";
	});

	it("returns one session for repeated and concurrent clicks on the same request", async () => {
		const stored: string[] = [];
		const call = () => createStripeCheckoutResponse({
			kind: "pay_and_save",
			amountPence: 2000,
			countryCode: "GB",
			originHeader: "https://phaseo.app",
			refererHeader: null,
			topUpRequest: {
				id: REQUEST,
				workspaceId: WORKSPACE,
				createdAt: "2026-10-28T15:00:00.000Z",
				expiresAt: "2026-10-28T15:30:00.000Z",
				onSessionCreated: async (sessionId) => { stored.push(sessionId); },
			},
		});
		const now = vi.spyOn(Date, "now");
		now.mockReturnValue(Date.parse("2026-10-28T15:05:00.000Z"));
		const [first, second] = await Promise.all([call(), call()]);
		now.mockReturnValue(Date.parse("2026-10-28T15:07:31.000Z"));
		const later = await call();
		now.mockRestore();

		const urls = await Promise.all([first, second, later].map(async (response) => (await response.json()).url));
		expect(new Set(urls)).toEqual(new Set(["https://checkout.stripe.com/c/pay/cs_test_1"]));
		expect(sessions.created).toBe(1);
		expect(new Set(stored)).toEqual(new Set(["cs_test_1"]));
	});

	it.each(["oneoff", "pay_and_save"] as const)("creates the %s payment session in USD with local-currency pricing turned off", async (kind) => {
		sessions.params.length = 0;
		const response = await createStripeCheckoutResponse({ kind, amountPence: 2000, countryCode: "GB", originHeader: "https://phaseo.app", refererHeader: null });

		expect(response.status).toBe(200);
		expect(sessions.params).toHaveLength(1);
		expect(sessions.params[0]).toMatchObject({
			mode: "payment",
			adaptive_pricing: { enabled: false },
			line_items: [{ price_data: { currency: "usd" } }],
		});
	});

	it.each([
		["oneoff", "One-off top-up"],
		["pay_and_save", "Top-up · card saved for future top-ups"],
	] as const)("names the %s line item from the catalogue and shows USD as $ for English buyers", async (kind, description) => {
		sessions.params.length = 0;
		await createStripeCheckoutResponse({ kind, amountPence: 2000, countryCode: "GB", originHeader: "https://phaseo.app", refererHeader: null, acceptLanguage: "en-GB,en;q=0.9" });

		expect(sessions.params[0]).toMatchObject({
			locale: "en",
			line_items: [{ price_data: { product_data: { name: "Phaseo credits", description } } }],
		});
	});

	it("leaves Stripe on the browser language for other buyers and uses their catalogue copy", async () => {
		sessions.params.length = 0;
		await createStripeCheckoutResponse({ kind: "oneoff", amountPence: 2000, countryCode: "FR", originHeader: "https://phaseo.app", refererHeader: null, acceptLanguage: "fr-FR,fr;q=0.9" });

		expect(sessions.params[0]).not.toHaveProperty("locale");
		expect(sessions.params[0]).toMatchObject({
			line_items: [{ price_data: { product_data: { name: "Crédits Phaseo", description: "Recharge ponctuelle" } } }],
		});
	});
});

describe("resolveCheckoutLanguage", () => {
	it.each([
		[null, "en", "One-off top-up"],
		["en-US", "en", "One-off top-up"],
		["de-DE,de;q=0.9", undefined, "Einmalige Aufladung"],
		["ko-KR", undefined, "One-off top-up"],
	] as const)("%s -> Stripe locale %s", (header, stripeLocale, description) => {
		const language = resolveCheckoutLanguage(header);
		expect(language.stripeLocale).toBe(stripeLocale);
		expect(language.copy.oneOffDescription).toBe(description);
	});

	it("asks \"Confirm it's you\" before any Stripe call when the risk score wants it", async () => {
		const before = sessions.created;
		const stepUp = { error: "step_up_required", assessment_id: "00000000-0000-4000-8000-0000000000bb", methods: ["email"], scope: "purchase" };
		risk.next = { ok: false, status: 403, body: stepUp };
		risk.calls.length = 0;
		try {
			const request = new Request("https://phaseo.app/api/checkout/create", { method: "POST" });
			const response = await createStripeCheckoutResponse({
				kind: "pay_and_save", amountPence: 50_000, countryCode: "GB", originHeader: "https://phaseo.app", refererHeader: null,
				request, riskSignals: { timeZone: "Europe/London" }, riskAssessmentId: "00000000-0000-4000-8000-0000000000cc",
			});
			expect(response.status).toBe(403);
			expect(await response.json()).toEqual(stepUp);
			expect(sessions.created).toBe(before);
			expect(risk.calls).toHaveLength(1);
			expect(risk.calls[0]).toMatchObject({
				userId: "user_1", workspaceId: WORKSPACE, flow: "checkout", amountCents: 50_000, purchaseCountry: "GB",
				request, clientSignals: { timeZone: "Europe/London" }, cardCreatedAt: null, assessmentId: "00000000-0000-4000-8000-0000000000cc",
			});
		} finally {
			risk.next = { ok: true, assessmentId: null };
		}
	});

	it("does not score API/CLI top-up requests or card-only sessions (an admin confirms those by email)", async () => {
		risk.calls.length = 0;
		await createStripeCheckoutResponse({ kind: "save_only", originHeader: "https://phaseo.app", refererHeader: null });
		await createStripeCheckoutResponse({
			kind: "pay_and_save", amountPence: 2000, countryCode: "GB", originHeader: "https://phaseo.app", refererHeader: null,
			topUpRequest: { id: "00000000-0000-4000-8000-0000000000dd", workspaceId: WORKSPACE, createdAt: "2026-10-28T15:00:00.000Z", expiresAt: "2026-10-28T15:30:00.000Z", onSessionCreated: async () => undefined },
		});
		expect(risk.calls).toHaveLength(0);
	});

	it("asks to confirm before saving a card when settings say so, before any Stripe call", async () => {
		const before = sessions.created;
		cardStepUp.required = { error: "step_up_required", action: "payment_methods", methods: ["email"], message: "Confirm" };
		try {
			const response = await createStripeCheckoutResponse({ kind: "save_only", originHeader: "https://phaseo.app", refererHeader: null });
			expect(response.status).toBe(403);
			expect(await response.json()).toMatchObject({ error: "step_up_required", action: "payment_methods" });
			expect(sessions.created).toBe(before);
			expect(cardStepUp.calls.at(-1)).toMatchObject({ userId: "user_1", workspaceId: WORKSPACE, action: "payment_methods" });
		} finally {
			cardStepUp.required = null;
		}
	});

	it("refuses checkout for a restricted workspace before any Stripe call", async () => {
		const before = sessions.created;
		workspaceRestricted = true;
		try {
			const response = await createStripeCheckoutResponse({ kind: "oneoff", amountPence: 2000, countryCode: "GB", originHeader: "https://phaseo.app", refererHeader: null });
			expect(response.status).toBe(403);
			expect((await response.json()).error).toBe("workspace_restricted");
			expect(sessions.created).toBe(before);
			expect(stripeCustomerOptions.at(-1)).toMatchObject({ refuseRestricted: true });
		} finally {
			workspaceRestricted = false;
		}
	});
});
