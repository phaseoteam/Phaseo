import { describe, it, expect, vi } from "vitest";
import type React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { AppIntlProvider } from "@/i18n/react";
import settingsUi from "../../../../../messages/en-GB/settings-ui.json";
import { CallbackNotice, ConnectionsBody } from "./ConnectionsSettings";
import { CONNECTORS } from "./connectorsCatalog";

let search = new URLSearchParams();
vi.mock("@/lib/navigation", () => ({ useSearchParams: () => search }));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
vi.mock("@/features/settings/connections/actions", () => ({ startConnection: vi.fn(), disconnectConnection: vi.fn(), updateConnection: vi.fn() }));
vi.mock("@/components/(gateway)/settings/PrivateSettingsQuery", () => ({ useSettingsRouter: () => ({ refresh: vi.fn() }) }));

function render(node: React.ReactNode) {
	return renderToStaticMarkup(<AppIntlProvider locale="en-GB" timeZone="UTC" messages={{ SettingsUI: settingsUi }}>{node}</AppIntlProvider>);
}

const data = {
	enabled: true,
	mcpUrl: "https://mcp.phaseo.app/mcp",
	connections: [
		{ id: "c1", handle: "linear", display_name: "Linear", server_url: "https://mcp.linear.app/mcp", status: "active" as const, last_used_at: null, created_at: "2026-10-22T00:00:00Z" },
		{ id: "c2", handle: "notion", display_name: "Notion", server_url: "https://mcp.notion.com/mcp", status: "needs_reauth" as const, last_used_at: null, created_at: "2026-10-22T00:00:00Z" },
	],
};

describe("Connections settings", () => {
	it("shows the hub address, the setup command, connections and the catalogue", () => {
		const html = render(<ConnectionsBody data={data} />);
		expect(html).toContain("https://mcp.phaseo.app/mcp");
		expect(html).toContain("claude mcp add --transport http phaseo https://mcp.phaseo.app/mcp");
		expect(html).toContain("Linear");
		expect(html).toContain("Tools appear as linear__…");
		expect(html).not.toContain("·");
		expect(html).toContain("Sign in again");
		expect(html).toContain("A site admin must allow Phaseo first.");
		for (const connector of CONNECTORS) expect(html).toContain(connector.name);
		// Only the connection that needs signing in again offers Reconnect; connected
		// catalogue entries offer another connection (it gets its own handle, linear-2).
		expect(html.match(/>Reconnect</g)?.length).toBe(1);
		expect(html.match(/>Connect another</g)?.length).toBe(2);
		expect(html.match(/>Rename</g)?.length).toBe(2);
	});

	it("warns about changed tools with the existing Alert", () => {
		const changed = { ...data, connections: [{ ...data.connections[0], tools_changed: ["create_issue", "delete_issue"] }] };
		const html = render(<ConnectionsBody data={changed} />);
		expect(html).toContain('role="alert"');
		expect(html).toContain("Linear changed its tools");
		expect(html).toContain("linear__create_issue, linear__delete_issue");
		expect(html).toContain("Mark as reviewed");
		expect(render(<ConnectionsBody data={data} />)).not.toContain("changed its tools");
	});

	it("says when nothing is connected", () => {
		expect(render(<ConnectionsBody data={{ ...data, connections: [] }} />)).toContain("Nothing connected yet.");
	});

	it("explains callback results and never echoes unknown error codes", () => {
		search = new URLSearchParams({ connected: "linear" });
		expect(render(<CallbackNotice />)).toContain("Connected. Its tools now appear");
		search = new URLSearchParams({ error: "session_mismatch" });
		expect(render(<CallbackNotice />)).toContain("Sign in to Phaseo as the person who started the connection.");
		search = new URLSearchParams({ error: "<script>x</script>" });
		const html = render(<CallbackNotice />);
		expect(html).toContain("Could not connect that server.");
		expect(html).not.toContain("script");
	});
});
