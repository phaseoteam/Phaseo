import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { loadDesktopFlags } from "./DesktopFlags";

const sdk = { initialize: vi.fn(), gate: vi.fn(), construct: vi.fn(), shutdown: vi.fn() };
const loadSdk = vi.fn(() => ({ StatsigClient: class {
	constructor(...args: unknown[]) { sdk.construct(...args); }
	initializeAsync = sdk.initialize;
	getFeatureGate = sdk.gate;
	shutdown = sdk.shutdown;
} }));

describe("desktop feature flags", () => {
	beforeEach(() => {
		vi.clearAllMocks();
		vi.doMock("@statsig/js-client", loadSdk);
		vi.stubGlobal("fetch", vi.fn());
		vi.stubEnv("VITE_STATSIG_CLIENT_KEY", "client-owned-fixture");
		vi.stubGlobal("localStorage", { getItem: () => "owned-anonymous-id", setItem: vi.fn() });
		vi.stubGlobal("window", { addEventListener: vi.fn() });
		sdk.initialize.mockResolvedValue(undefined);
	});
	afterEach(() => { vi.doUnmock("@statsig/js-client"); vi.unstubAllGlobals(); vi.unstubAllEnvs(); });
	it.each(["", "invalid"])("skips the SDK without a public client key (%s)", async key => {
		vi.stubEnv("VITE_STATSIG_CLIENT_KEY", key);
		expect(await loadDesktopFlags()).toEqual({ browserSuggestions: true, orbitWebhooks: false });
		expect(loadSdk).not.toHaveBeenCalled();
	});
	it.each([true, false])("uses a recognized remote gate: %s", async value => {
		sdk.gate.mockReturnValue({ value, details: { reason: "Network:Recognized" } });
		expect(await loadDesktopFlags()).toEqual({ browserSuggestions: value, orbitWebhooks: value });
		expect(loadSdk).toHaveBeenCalledOnce();
		expect(sdk.gate).toHaveBeenCalledWith("desktop_browser_suggestions");
		expect(sdk.gate).toHaveBeenCalledWith("desktop_orbit_webhooks");
		expect(sdk.initialize).toHaveBeenCalledWith({ timeoutMs: 2000 });
		expect(sdk.construct).toHaveBeenCalledWith("client-owned-fixture", expect.objectContaining({ userID: "owned-anonymous-id" }), expect.objectContaining({ loggingEnabled: "disabled", includeCurrentPageUrlWithEvents: false }));
	});
	it.each(["NoValues", "Network:Unrecognized"])("preserves suggestions when the gate is unavailable: %s", async reason => {
		sdk.gate.mockReturnValue({ value: false, details: { reason } });
		expect(await loadDesktopFlags()).toEqual({ browserSuggestions: true, orbitWebhooks: false });
	});
});
