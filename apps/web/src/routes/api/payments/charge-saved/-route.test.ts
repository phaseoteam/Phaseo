import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { serverRouteHandler } from "@/lib/testing/serverRoute";

const { mockGetStripe, mockCreateAdminClient } = vi.hoisted(() => ({ mockGetStripe: vi.fn(), mockCreateAdminClient: vi.fn() }));

vi.mock("@/lib/stripe", () => ({ getStripe: mockGetStripe }));
vi.mock("@/utils/supabase/admin", () => ({ createAdminClient: mockCreateAdminClient }));

const TOKEN = "internal-payments-token-for-tests";

// The route reads the token at module load, so re-import it after each env change.
async function loadPost() {
	vi.resetModules();
	const { Route } = await import("./index");
	return serverRouteHandler(Route, "POST");
}

function chargeRequest(headers: Record<string, string>): Request {
	return new Request("https://phaseo.app/api/payments/charge-saved", {
		method: "POST",
		headers: { "content-type": "application/json", ...headers },
		body: JSON.stringify({ customerId: "cus_test", workspace_id: "ws_test", amount_pence: 1000 }),
	});
}

describe("POST /api/payments/charge-saved internal token", () => {
	const previous = { payments: process.env.INTERNAL_PAYMENTS_TOKEN, api: process.env.INTERNAL_API_TOKEN };

	beforeEach(() => {
		vi.resetAllMocks();
		process.env.INTERNAL_PAYMENTS_TOKEN = TOKEN;
		delete process.env.INTERNAL_API_TOKEN;
		vi.spyOn(console, "warn").mockImplementation(() => {});
	});

	afterEach(() => {
		vi.restoreAllMocks();
		if (previous.payments === undefined) delete process.env.INTERNAL_PAYMENTS_TOKEN;
		else process.env.INTERNAL_PAYMENTS_TOKEN = previous.payments;
		if (previous.api === undefined) delete process.env.INTERNAL_API_TOKEN;
		else process.env.INTERNAL_API_TOKEN = previous.api;
	});

	it.each([
		["missing", {}],
		["wrong", { "x-internal-payments-token": "not-the-token" }],
		["prefix of the real", { "x-internal-payments-token": TOKEN.slice(0, -1) }],
		["longer than the real", { "x-internal-payments-token": `${TOKEN}x` }],
	])("rejects a %s token with 403 before touching Stripe or the database", async (_label, headers) => {
		const post = await loadPost();
		const response = await post(chargeRequest(headers));

		expect(response.status).toBe(403);
		await expect(response.json()).resolves.toEqual({ error: "unauthorised" });
		expect(mockGetStripe).not.toHaveBeenCalled();
		expect(mockCreateAdminClient).not.toHaveBeenCalled();
	});

	it("lets the correct token past the auth check", async () => {
		const post = await loadPost();
		// Stop right after auth: the first dependency the handler reaches throws.
		mockGetStripe.mockImplementation(() => { throw new Error("stop after auth"); });
		mockCreateAdminClient.mockImplementation(() => { throw new Error("stop after auth"); });
		vi.spyOn(console, "error").mockImplementation(() => {});

		const response = await post(chargeRequest({ "x-internal-payments-token": TOKEN }));

		expect(response.status).not.toBe(403);
		expect(await response.json()).not.toEqual({ error: "unauthorised" });
	});

	describe("one charge per purchase attempt", () => {
		const ATTEMPT = "3f2b8c1e-4d5a-4b6c-8d7e-9f0a1b2c3d4e";
		let createPaymentIntent: ReturnType<typeof vi.fn>;

		beforeEach(() => {
			createPaymentIntent = vi.fn().mockResolvedValue({ status: "succeeded", client_secret: "pi_secret" });
			mockGetStripe.mockReturnValue({ paymentIntents: { create: createPaymentIntent } });
			const maybeSingle = vi.fn().mockResolvedValue({ data: { stripe_customer_id: "cus_test" }, error: null });
			const restriction = vi.fn().mockResolvedValue({ data: { restricted_at: null }, error: null });
			mockCreateAdminClient.mockReturnValue({
				from: (table: string) => ({
					select: () => ({
						eq: () => ({ maybeSingle: table === "wallets" ? maybeSingle : restriction }),
					}),
				}),
			});
		});

		function charge(extra: Record<string, unknown>): Request {
			return new Request("https://phaseo.app/api/payments/charge-saved", {
				method: "POST",
				headers: { "content-type": "application/json", "x-internal-payments-token": TOKEN },
				body: JSON.stringify({
					customerId: "cus_test", workspace_id: "ws_test", amount_pence: 1000,
					event_type: "top_up", country_code: "GB", ...extra,
				}),
			});
		}

		it("refuses a charge without a purchase attempt id, before Stripe", async () => {
			const post = await loadPost();
			const response = await post(charge({}));
			expect(response.status).toBe(400);
			expect(createPaymentIntent).not.toHaveBeenCalled();
		});

		it("passes the attempt id to Stripe as the idempotency key", async () => {
			const post = await loadPost();
			const response = await post(charge({ purchase_attempt_id: ATTEMPT }));
			expect(response.status).toBe(200);
			expect(createPaymentIntent).toHaveBeenCalledTimes(1);
			const [params, options] = createPaymentIntent.mock.calls[0];
			expect(options).toEqual({ idempotencyKey: `saved-card-top-up:ws_test:${ATTEMPT}` });
			expect(params.metadata.purchase_attempt_id).toBe(ATTEMPT);
		});
	});

	it("fails closed when no token is configured", async () => {
		delete process.env.INTERNAL_PAYMENTS_TOKEN;
		vi.spyOn(console, "error").mockImplementation(() => {});
		const post = await loadPost();
		const response = await post(chargeRequest({ "x-internal-payments-token": "" }));
		expect(response.status).toBe(500);
	});
});
