import { describe, expect, it } from "vitest";
import { toggleChatConnection } from "@phaseo/app-kit/mcp-connections";
import { accountCanUseConnections, chatSupportsConnections, connectionLogoCandidates, connectionRows, connectionToggle, parseConnectionsResponse, validatePhaseoConnections, type ChatConnection } from "./phaseoConnections";

const connection = (handle: string, extra: Partial<ChatConnection> = {}): ChatConnection => ({ id: `id-${handle}`, handle, display_name: handle, server_url: `https://mcp.${handle}.app/mcp`, status: "active", ...extra });

describe("Connections in the composer", () => {
	it("ticks saved connections, disables ones needing a new sign-in, and stops at five", () => {
		const list = [connection("linear"), connection("notion", { status: "needs_reauth" }), connection("sentry", { tools_changed: ["create_alert"] }), ...["a1", "a2", "a3", "a4"].map(handle => connection(handle))];
		const rows = connectionRows(list, { handles: ["linear", "notion", "a1", "a2", "a3"] });
		expect(rows.map(row => [row.connection.handle, row.checked, row.disabled])).toEqual([
			["linear", true, undefined], ["notion", false, "needs_reauth"], ["sentry", false, undefined],
			["a1", true, undefined], ["a2", true, undefined], ["a3", true, undefined], ["a4", false, undefined],
		]);
		expect(rows.find(row => row.connection.handle === "sentry")?.toolsChanged).toEqual(["create_alert"]);
		// Five usable ticks: the rest can't be ticked until one is turned off.
		const full = connectionRows(list, { handles: ["linear", "a1", "a2", "a3", "a4"] });
		expect(full.find(row => row.connection.handle === "sentry")?.disabled).toBe("limit");
		expect(full.filter(row => row.checked)).toHaveLength(5);
	});

	it("keeps the choice per chat, dropping always-allowed tools of a connection turned off", () => {
		const on = toggleChatConnection(undefined, "linear", true);
		expect(on).toEqual({ handles: ["linear"] });
		const allowed = { handles: ["linear", "notion"], alwaysAllow: { linear: ["create_issue"] } };
		expect(toggleChatConnection(allowed, "linear", false)).toEqual({ handles: ["notion"] });
	});

	it("asks for a new sign-in only when turning one on with a key that lacks connections:use", () => {
		expect(connectionToggle({ scopeGranted: false }, true)).toBe("sign-in");
		expect(connectionToggle({ scopeGranted: false }, false)).toBe("save");
		expect(connectionToggle({ scopeGranted: true }, true)).toBe("save");
		expect(accountCanUseConnections({ harness: "phaseo", phaseoScopes: ["gateway:access", "connections:use"] })).toBe(true);
		expect(accountCanUseConnections({ harness: "phaseo" })).toBe(false);
		expect(accountCanUseConnections({ harness: "codex", phaseoScopes: ["connections:use"] })).toBe(false);
		expect(chatSupportsConnections({ harness: "phaseo", mode: "chat" })).toBe(true);
		expect(chatSupportsConnections({ harness: "phaseo", mode: "code" })).toBe(false);
	});

	it("checks a saved choice from the window", () => {
		expect(validatePhaseoConnections({ handles: ["linear"], alwaysAllow: { linear: ["create_issue", "create_issue"] } })).toEqual({ handles: ["linear"], alwaysAllow: { linear: ["create_issue"] } });
		expect(validatePhaseoConnections({ handles: [] })).toEqual({ handles: [] });
		for (const invalid of [null, { handles: "linear" }, { handles: ["Linear"] }, { handles: ["a", "a"] }, { handles: ["a", "b", "c", "d", "e", "f"] }, { handles: ["a"], alwaysAllow: { a: [1] } }, { handles: ["a"], alwaysAllow: { a: ["x\n"] } }]) {
			expect(() => validatePhaseoConnections(invalid)).toThrow("Invalid connections");
		}
	});

	it("reads the web API's list, hiding everything when the deployment has no Connections", () => {
		expect(parseConnectionsResponse({ enabled: false, connections: [connection("linear")] })).toEqual({ enabled: false, connections: [] });
		expect(parseConnectionsResponse({ enabled: true, connections: [{ ...connection("linear"), status: "unknown" }, connection("notion", { display_name: "" })] })).toEqual({ enabled: true, connections: [connection("notion", { display_name: "notion" })] });
	});

	it("guesses a service's logo from its server's address", () => {
		expect(connectionLogoCandidates("https://mcp.linear.app/mcp")).toEqual(["linear"]);
		expect(connectionLogoCandidates("https://mcp.cloudflare.com/mcp")).toEqual(["cloudflare"]);
		expect(connectionLogoCandidates("https://api.tools.example.dev/mcp")).toEqual(["example", "tools"]);
		expect(connectionLogoCandidates("not a url")).toEqual([]);
	});
});
