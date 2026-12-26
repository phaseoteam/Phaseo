import { afterEach, expect, it, vi } from "vitest";
import { handleStripeWebhook } from "./stripeWebhook";

const mocks = vi.hoisted(() => ({ from: vi.fn(), verify: vi.fn() }));
vi.mock("@supabase/supabase-js", () => ({ createClient: () => ({ from: mocks.from }) }));
vi.mock("@/lib/stripe", () => ({
    getStripe: () => ({ webhooks: { constructEventAsync: mocks.verify } }),
}));

afterEach(() => { vi.unstubAllEnvs(); });

it.each([
    ["Processing", 0, "Canceled", 200],
    ["Failed", 0, "Canceled", 200],
    ["Canceled", 0, "Canceled", 200],
    ["Paid", 500, "Paid", 200],
    ["Processing", 500, "Processing", 200],
    ["missing", 0, "missing", 500],
] as const)("handles cancellation for %s with amount %i", async (status, amount, expected, code) => {
    vi.stubEnv("STRIPE_WEBHOOK_SECRET", "fixture");
    vi.stubEnv("PUBLIC_SUPABASE_URL", "https://example.test");
    vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "fixture");
    mocks.verify.mockResolvedValue({ type: "payment_intent.canceled", livemode: true,
        data: { object: { id: "pi_fixture", metadata: { purpose: "top_up" } } } });
    const row = { workspace_id: "ws", ref_type: "Stripe_Payment_Intent", ref_id: "pi_fixture",
        status, amount_nanos: amount };
    mocks.from.mockImplementation((table) => {
        expect(table).toBe("credit_ledger");
        let matches = true;
        let patch = {};
        return {
            select() { return this; },
            update(value: object) { patch = value; return this; },
            eq(key: keyof typeof row, value: unknown) { matches &&= row[key] === value; return this; },
            maybeSingle() { return { data: matches && status !== "missing" ? row : null }; },
            in(key: keyof typeof row, values: unknown[]) {
                if (matches && values.includes(row[key])) Object.assign(row, patch);
                return { error: null };
            },
        };
    });
    const response = await handleStripeWebhook(new Request("https://example.test", { method: "POST", body: "{}" }));
    expect(response.status).toBe(code);
    expect(row.status).toBe(expected);
    expect(row.amount_nanos).toBe(amount);
});
