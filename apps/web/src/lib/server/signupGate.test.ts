import { describe, expect, it, vi } from "vitest";

vi.mock("@/utils/supabase/admin", () => ({ createAdminClient: vi.fn() }));

import { verifyTurnstileToken } from "./signupGate";

const reply = (body: unknown, status = 200) => vi.fn(async () => new Response(JSON.stringify(body), { status }));

describe("verifyTurnstileToken", () => {
	it("skips the check without a secret only in local development", async () => {
		const fetcher = reply({ success: true });
		await expect(verifyTurnstileToken("token", null, { secret: "", fetcher, development: true })).resolves.toEqual({ ok: true, skipped: true });
		expect(fetcher).not.toHaveBeenCalled();
	});

	it("fails closed when a deployed Worker has no secret", async () => {
		const fetcher = reply({ success: true });
		await expect(verifyTurnstileToken(null, null, { secret: "", fetcher, development: false })).resolves.toEqual({ ok: false, reason: "turnstile-not-configured" });
		expect(fetcher).not.toHaveBeenCalled();
	});

	it("refuses a missing token without calling Cloudflare", async () => {
		const fetcher = reply({ success: true });
		await expect(verifyTurnstileToken("  ", null, { secret: "s", fetcher })).resolves.toEqual({ ok: false, reason: "missing-input-response" });
		expect(fetcher).not.toHaveBeenCalled();
	});

	it("accepts a token Cloudflare confirms, sending the secret and client IP", async () => {
		const fetcher = reply({ success: true });
		await expect(verifyTurnstileToken("tok", "203.0.113.9", { secret: "s3cret", fetcher })).resolves.toEqual({ ok: true, skipped: false });
		const [url, init] = fetcher.mock.calls[0] as unknown as [string, RequestInit];
		expect(url).toBe("https://challenges.cloudflare.com/turnstile/v0/siteverify");
		const body = init.body as URLSearchParams;
		expect(body.get("secret")).toBe("s3cret");
		expect(body.get("response")).toBe("tok");
		expect(body.get("remoteip")).toBe("203.0.113.9");
	});

	it("refuses a token Cloudflare rejects, with its error codes", async () => {
		const fetcher = reply({ success: false, "error-codes": ["timeout-or-duplicate"] });
		await expect(verifyTurnstileToken("tok", null, { secret: "s", fetcher })).resolves.toEqual({ ok: false, reason: "timeout-or-duplicate" });
	});

	it("fails closed when Cloudflare can't be reached", async () => {
		const fetcher = vi.fn(async () => {
			throw new TypeError("network down");
		});
		await expect(verifyTurnstileToken("tok", null, { secret: "s", fetcher })).resolves.toEqual({ ok: false, reason: "TypeError" });
	});
});
