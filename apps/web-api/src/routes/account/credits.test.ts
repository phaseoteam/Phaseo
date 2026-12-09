import { afterEach, describe, expect, it, vi } from "vitest";
import app from "@/index";
import { parseLowBalanceThresholdNanos } from "./credits";

// The fixtures' users have a verified TOTP factor, so their session must have used it (aal2).
const token = (claims: Record<string, unknown> = {}) => `header.${btoa(JSON.stringify({ sub: "user-1", aal: "aal2", ...claims })).replace(/=+$/, "")}.signature`;
const sessionToken = token();
// A session that verified an authenticator code a minute ago.
const freshTotpToken = () => token({ amr: [{ method: "password", timestamp: 1 }, { method: "totp", timestamp: Math.floor(Date.now() / 1000) - 60 }] });
const ENV = { ENV: "development", SUPABASE_URL: "https://example.supabase.co", SUPABASE_ANON_KEY: "anon-key", SUPABASE_SERVICE_ROLE_KEY: "service-role-key" };
const TOTP = [{ factor_type: "totp", status: "verified", created_at: "2026-01-01T00:00:00Z" }];

afterEach(() => vi.unstubAllGlobals());

describe("account credit routes", () => {
	function autoTopUpRequest(factors: unknown[], emailGrant = false) {
		const rpcCalls: Array<{ name: string; args: Record<string, unknown> }> = [];
		vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
			const url = String(input);
			if (url.includes("/auth/v1/user")) {
				return Response.json({ id: "user-1", factors });
			}
			if (url.includes("/rpc/step_up_grant_active")) return Response.json(emailGrant);
			if (url.includes("workspace_members")) {
				return Response.json(url.includes("select=workspace_id") ? [{ workspace_id: "workspace-1" }] : [{ role: "admin" }]);
			}
			if (url.includes("/rpc/update_workspace_auto_top_up")) {
				const args = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
				rpcCalls.push({ name: "update_workspace_auto_top_up", args });
				if (args.p_enabled === true && args.p_mfa_enabled !== true) {
					return Response.json({ code: "P0001", message: "mfa_required" }, { status: 400 });
				}
				return Response.json([{ workspace_id: "workspace-1", auto_top_up_enabled: args.p_enabled }]);
			}
			return Response.json([]);
		}));
		return { rpcCalls };
	}
	const put = (body: Record<string, unknown>, bearer = freshTotpToken()) => app.request("https://phaseo.app/api/account/credits/auto-top-up", {
		method: "PUT",
		headers: { authorization: `Bearer ${bearer}`, "content-type": "application/json" },
		body: JSON.stringify({ workspaceId: "workspace-1", ...body }),
	}, ENV);

	it("refuses to turn on Auto Top-Up without two-factor sign-in, whatever the old bypass says", async () => {
		const { rpcCalls } = autoTopUpRequest([]);
		for (const body of [
			{ enabled: true, topUpAmount: 20_000_000_000 },
			{ enabled: true, topUpAmount: 20_000_000_000, mfaBypassAcknowledged: true, mfaBypassPhrase: "I ACCEPT THE RISK" },
		]) {
			const response = await put(body, sessionToken);
			expect(response.status).toBe(400);
			await expect(response.json()).resolves.toMatchObject({ error: "mfa_required" });
		}
		expect(rpcCalls).toHaveLength(0);
	});

	it("asks for an authenticator code from the last 10 minutes to turn it on or change it", async () => {
		const { rpcCalls } = autoTopUpRequest(TOTP);
		const stale = token({ amr: [{ method: "totp", timestamp: Math.floor(Date.now() / 1000) - 11 * 60 }] });
		for (const bearer of [sessionToken, stale]) {
			const response = await put({ enabled: true, topUpAmount: 20_000_000_000 }, bearer);
			expect(response.status).toBe(403);
			await expect(response.json()).resolves.toMatchObject({ error: "step_up_required", action: "auto_top_up", methods: ["totp"] });
		}
		expect(rpcCalls).toHaveLength(0);
	});

	it("turns it on with a fresh authenticator code and never passes a bypass on", async () => {
		const { rpcCalls } = autoTopUpRequest(TOTP);
		const response = await put({ enabled: true, topUpAmount: 20_000_000_000, mfaBypassAcknowledged: true, mfaBypassPhrase: "I ACCEPT THE RISK" });
		expect(response.status).toBe(200);
		expect(rpcCalls).toHaveLength(1);
		expect(rpcCalls[0].args).toMatchObject({ p_enabled: true, p_mfa_enabled: true, p_mfa_bypass_acknowledged: false, p_mfa_bypass_phrase: null });
	});

	it("asks for an emailed code, not the app's, while the authenticator is under a day old", async () => {
		const added = [{ factor_type: "totp", status: "verified", created_at: new Date(Date.now() - 3_600_000).toISOString() }];
		const withSession = token({ session_id: "33333333-3333-4333-8333-333333333333", amr: [{ method: "totp", timestamp: Math.floor(Date.now() / 1000) - 60 }] });
		autoTopUpRequest(added);
		const response = await put({ enabled: true, topUpAmount: 20_000_000_000 }, withSession);
		expect(response.status).toBe(403);
		await expect(response.json()).resolves.toMatchObject({ error: "step_up_required", action: "auto_top_up", methods: ["email"] });
		const { rpcCalls } = autoTopUpRequest(added, true);
		expect((await put({ enabled: true, topUpAmount: 20_000_000_000 }, withSession)).status).toBe(200);
		expect(rpcCalls).toHaveLength(1);
	});

	it("always lets it be turned off", async () => {
		const { rpcCalls } = autoTopUpRequest([]);
		const response = await put({ enabled: false }, sessionToken);
		expect(response.status).toBe(200);
		expect(rpcCalls[0].args).toMatchObject({ p_enabled: false });
	});

	it.each([
		[1_000_000_000, "minimum_top_up"],
		[4_999_999_999, "minimum_top_up"],
		[1_000_000_001_000_000, "maximum_top_up"],
	])("refuses an Auto Top-Up amount of %d nanos the Stripe webhook would not credit", async (topUpAmount, error) => {
		const { rpcCalls } = autoTopUpRequest(TOTP);
		const response = await put({ enabled: true, topUpAmount });
		expect(response.status).toBe(400);
		await expect(response.json()).resolves.toMatchObject({ error });
		expect(rpcCalls).toHaveLength(0);
	});

	it("rejects unsupported notification sample kinds before calling the gateway", async () => {
		const calls: string[] = [];
		vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
			const url = String(input);
			calls.push(url);
			if (url.includes("/auth/v1/user")) return Response.json({ id: "user-1" });
			if (url.includes("workspace_members")) return Response.json([{ role: "admin" }]);
			if (url.includes("/workspaces")) return Response.json([{ owner_user_id: "user-1" }]);
			return Response.json([]);
		}));
		const response = await app.request("https://phaseo.app/api/account/credits/notification-destinations/test", {
			method: "POST",
			headers: { authorization: `Bearer ${sessionToken}`, "content-type": "application/json" },
			body: JSON.stringify({ workspaceId: "workspace-1", type: "email", target: "owner@example.com", kind: "other" }),
		}, { ENV: "development", SUPABASE_URL: "https://example.supabase.co", SUPABASE_ANON_KEY: "anon-key", SUPABASE_SERVICE_ROLE_KEY: "service-role-key" });
		expect(response.status).toBe(400);
		expect(calls.some((url) => url.includes("/internal/notification-tests"))).toBe(false);
	});
	it("accepts non-negative low-balance thresholds with up to two decimal places", () => {
		expect(parseLowBalanceThresholdNanos(0)).toBe(0);
		expect(parseLowBalanceThresholdNanos(12)).toBe(12_000_000_000);
		expect(parseLowBalanceThresholdNanos(12.3)).toBe(12_300_000_000);
		expect(parseLowBalanceThresholdNanos(12.34)).toBe(12_340_000_000);
		expect(parseLowBalanceThresholdNanos(0.01)).toBe(10_000_000);
	});

	it("rejects invalid or over-precise low-balance thresholds", () => {
		expect(parseLowBalanceThresholdNanos(-1)).toBeNull();
		expect(parseLowBalanceThresholdNanos(12.345)).toBeNull();
		expect(parseLowBalanceThresholdNanos("not-a-number")).toBeNull();
	});

	it("rejects unauthenticated balance reads and marks them private", async () => {
		const response = await app.request("https://phaseo.app/api/account/credits/balance?workspaceId=workspace-1", {}, { ENV: "development" });
		expect(response.status).toBe(401);
		expect(response.headers.get("cache-control")).toBe("private, no-store");
		expect(response.headers.get("vary")).toBe("Authorization, Cookie");
	});

	it("returns an empty private redeem bootstrap for signed-out users", async () => {
		const response = await app.request("https://phaseo.app/api/account/credits/redeem-initial", {}, { ENV: "development" });
		expect(response.status).toBe(200);
		expect(response.headers.get("cache-control")).toBe("private, no-store");
		expect(response.headers.get("cloudflare-cdn-cache-control")).toBeNull();
		await expect(response.json()).resolves.toEqual({
			activeWorkspaceId: null,
			invoiceTeamIds: [],
			signedIn: false,
			teamOptions: [],
		});
	});

	it("uses the active workspace cookie only after bearer and membership verification", async () => {
		vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
			const url = String(input);
			if (url.includes("/auth/v1/user")) {
				return new Response(JSON.stringify({
					id: "user-1",
					email: "user@example.com",
				}), { status: 200 });
			}
			if (url.includes("workspace_members")) {
				return new Response(JSON.stringify([{ workspace_id: "workspace-1" }]), { status: 200 });
			}
			if (url.includes("wallets")) {
				return new Response(JSON.stringify([{ balance_nanos: 12_500_000_000 }]), { status: 200 });
			}
			return new Response(JSON.stringify([]), { status: 200 });
		}));

		const response = await app.request(
			"https://phaseo.app/api/account/credits/balance",
			{
				headers: {
					authorization: `Bearer ${sessionToken}`,
					cookie: "activeWorkspaceId=workspace-1",
				},
			},
			{
				ENV: "development",
				SUPABASE_URL: "https://example.supabase.co",
				SUPABASE_ANON_KEY: "anon-key",
				SUPABASE_SERVICE_ROLE_KEY: "service-role-key",
			},
		);

		expect(response.status).toBe(200);
		expect(response.headers.get("cache-control")).toBe("private, no-store");
		expect(response.headers.get("cloudflare-cdn-cache-control")).toBeNull();
		await expect(response.json()).resolves.toEqual({ initialBalance: 12.5 });
	});
});
