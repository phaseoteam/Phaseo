import { afterEach, describe, expect, it, vi } from "vitest";
import type React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { AppIntlProvider } from "@/i18n/react";
import { englishCommonMessages } from "@/i18n/default-messages";
import product from "../../../../messages/en-GB/product.json";
import { answerMcpApproval, requestMcpApproval } from "@/lib/chat/mcpApprovalStore";
import type { ChatConnection } from "@/lib/chat/mcpConnections";
import { ChatToolCallMarkers } from "@/components/(chat)/ChatMessageMarkers";
import { ChatConnectionsPanel, ChatConnectionsProvider, McpApprovalCard, connectionLogoId, type ChatConnectionsValue } from "./ChatConnections";

vi.mock("@/i18n/navigation", () => ({
	Link: ({ href, children, ...rest }: { href: string; children: React.ReactNode }) => <a href={href} {...rest}>{children}</a>,
}));

const connections: ChatConnection[] = [
	{ id: "c1", handle: "linear", display_name: "Linear", server_url: "https://mcp.linear.app/mcp", status: "active", tools_changed: ["create_issue"] },
	{ id: "c2", handle: "notion", display_name: "Notion", server_url: "https://mcp.notion.com/mcp", status: "needs_reauth" },
	{ id: "c3", handle: "cf", display_name: "Cloudflare", server_url: "https://mcp.cloudflare.com/mcp", status: "active" },
];

function state(overrides: Partial<ChatConnectionsValue> = {}): ChatConnectionsValue {
	return {
		available: true,
		loading: false,
		failed: false,
		connections,
		settings: { handles: ["linear"] },
		selectedHandles: ["linear"],
		toggle: vi.fn(),
		resolveMcp: () => null,
		...overrides,
	};
}

function render(node: React.ReactNode, value = state()) {
	return renderToStaticMarkup(
		<AppIntlProvider locale="en-GB" timeZone="UTC" messages={{ Product: product, Common: englishCommonMessages }}>
			<ChatConnectionsProvider value={value}>{node}</ChatConnectionsProvider>
		</AppIntlProvider>,
	);
}

afterEach(() => {
	answerMcpApproval("m1", []);
});

describe("the composer's Connections panel", () => {
	it("lists connections by handle, ticks the chat's, and warns about changed tools with an Alert", () => {
		const html = render(<ChatConnectionsPanel onBack={() => {}} />);
		expect(html).toContain("Pick the services this chat may use.");
		for (const handle of ["linear", "notion", "cf"]) expect(html).toContain(`>${handle}<`);
		expect(html.match(/aria-checked="true"/g)?.length).toBe(1);
		expect(html).toContain('role="alert"');
		expect(html).toContain("Changed: create_issue.");
		expect(html).toContain("Sign in again in Settings to use it.");
		expect(html).toContain('href="/settings/connections"');
		// The service icon is its own element, apart from the name.
		expect(html).toMatch(/<img[^>]*cloudflare[^>]*>/i);
		expect(html).not.toContain("·");
		expect(html).not.toContain("rounded-full");
	});

	it("offers Connect a service when nothing is connected", () => {
		const html = render(<ChatConnectionsPanel onBack={() => {}} />, state({ connections: [], settings: undefined, selectedHandles: [] }));
		expect(html).toContain("You haven&#x27;t connected a service yet.");
		expect(html).toMatch(/<a href="\/settings\/connections"[^>]*>Connect a service<\/a>/);
	});
});

describe("the approval card", () => {
	it("shows the call with its details, Approve, Deny and always allow", () => {
		void requestMcpApproval("m1", [{ id: "call_b", name: "linear__create_issue", inputText: '{"title":"Bug"}' }]);
		const html = render(<McpApprovalCard messageId="m1" />);
		expect(html).toContain('data-testid="mcp-approval-card"');
		expect(html).toContain("Run Create issue in Linear?");
		expect(html).toContain("This tool can change data in Linear.");
		expect(html).toContain("&quot;title&quot;: &quot;Bug&quot;");
		expect(html).toContain(">Approve<");
		expect(html).toContain(">Deny<");
		expect(html).toContain("Always allow this tool in this chat");
		expect(html).toContain("rounded-md");
	});

	it("renders nothing when no call is waiting", () => {
		expect(render(<McpApprovalCard messageId="m9" />)).toBe("");
	});
});

describe("tool rows", () => {
	it("shows a connection's call as 'Service: tool' with a detail from the result", () => {
		const html = render(
			<ChatToolCallMarkers
				messageId="m2"
				toolCalls={[{ id: "1", type: "function_call", name: "linear__create_issue", status: "completed", inputText: '{"title":"Bug"}', output: '{"status":"ok","server":"linear","tool":"create_issue","content":"{\\"identifier\\":\\"PHA-812\\"}"}' }]}
			/>,
		);
		expect(html).toContain('data-testid="mcp-tool-row"');
		expect(html).toContain("Linear: Create issue");
		expect(html).toContain("PHA-812");
		expect(html).toContain('aria-expanded="false"');
		expect(html).not.toContain("·");
	});

	it("says a call is waiting for approval, and leaves other tools to the usual row", () => {
		void requestMcpApproval("m1", [{ id: "2", name: "linear__delete_issue" }]);
		const html = render(
			<ChatToolCallMarkers
				messageId="m1"
				toolCalls={[
					{ id: "2", type: "function_call", name: "linear__delete_issue", status: "completed" },
					{ id: "3", type: "function_call", name: "gateway:web_search", status: "completed" },
				]}
			/>,
		);
		expect(html).toContain("Waiting for approval");
		expect(html.match(/data-testid="mcp-tool-row"/g)?.length).toBe(1);
	});
});

describe("connectionLogoId", () => {
	it("uses the catalogue entry for a known server", () => {
		expect(connectionLogoId("https://mcp.linear.app/mcp", "Work tracker")).toBe("linear");
	});
	it("falls back to a known logo matching the service name for servers outside the catalogue", () => {
		expect(connectionLogoId("https://api.githubcopilot.com/mcp/", "GitHub")).toBe("github");
	});
	it("returns null when neither the server nor the name has a logo", () => {
		expect(connectionLogoId("https://mcp.example.com/mcp", "Internal tools")).toBeNull();
		expect(connectionLogoId(null, null)).toBeNull();
	});
});
