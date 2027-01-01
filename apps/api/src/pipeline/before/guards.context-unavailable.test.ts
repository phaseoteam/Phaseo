import { checkDatabaseResponse } from "./databaseAvailability";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { guardContext, isTransientDatabaseError } from "./guards";
import { fetchGatewayContext } from "./context";

vi.mock("./context", () => ({
	fetchGatewayContext: vi.fn(),
}));

const fetchGatewayContextMock = vi.mocked(fetchGatewayContext);

function guard() {
	return guardContext({
		workspaceId: "team_123",
		apiKeyId: "key_123",
		endpoint: "chat.completions",
		capability: "text.generate",
		model: "anthropic/claude-sonnet-4.6",
		requestId: "req_ctx_1",
	});
}

describe("guardContext when the database is busy", () => {
	beforeEach(() => {
		fetchGatewayContextMock.mockReset();
		vi.spyOn(console, "error").mockImplementation(() => {});
		vi.spyOn(console, "warn").mockImplementation(() => {});
	});

	it("returns a retryable 503 with Retry-After when the context RPC hits the statement timeout", async () => {
		fetchGatewayContextMock.mockRejectedValue(
			new Error("gateway_context_bundle_error:canceling statement due to statement timeout"),
		);
		const result = await guard();
		expect(result.ok).toBe(false);
		if (result.ok) return;
		expect(result.response.status).toBe(503);
		expect(result.response.headers.get("Retry-After")).toBe("2");
		const body = await result.response.json();
		expect(body).toMatchObject({
			reason: "gateway_context_unavailable",
			retryable: true,
			error_origin: "gateway",
			error_type: "system",
			error: { code: "service_unavailable", type: "service_unavailable" },
		});
		expect(body.description).toContain("Retry-After");
	});

	it("keeps other context failures as 500 gateway errors", async () => {
		fetchGatewayContextMock.mockRejectedValue(new Error("workspace_context_enrichment_missing"));
		const result = await guard();
		expect(result.ok === false && result.response.status).toBe(500);
		if (result.ok) return;
		expect((await result.response.json()).reason).toBe("gateway_context_failed");
	});
});

describe("isTransientDatabaseError", () => {
	it.each([
		new Error("gateway_context_rpc_error:canceling statement due to statement timeout"),
		new Error("gateway_context_rpc_error:canceling statement due to lock timeout"),
		new Error("wrapped", { cause: { code: "57014", message: "x" } }),
		new Error("wrapped", { cause: { code: "53300" } }),
		new Error("remaining connection slots are reserved for roles with the SUPERUSER attribute"),
		"sorry, too many clients already",
	])("treats %s as transient", (error) => {
		expect(isTransientDatabaseError(error)).toBe(true);
	});

	it.each([
		new Error("gateway_context_bundle_workspace_mismatch"),
		new Error("canceling statement due to user request"),
		new Error("connection reset"),
		null,
		undefined,
		{ code: "23505" },
	])("treats %s as a real failure", (error) => {
		expect(isTransientDatabaseError(error)).toBe(false);
	});
});

it.each([0, 502, 503, 504, 520, 521, 522, 523, 524])("classifies a Supabase %i as transient", status => {
    expect.assertions(1);
    try { checkDatabaseResponse({ status, error: { message: "upstream" } }); }
    catch (error) { expect(isTransientDatabaseError(error)).toBe(true); }
});
it("leaves successful and application errors alone", () => {
    checkDatabaseResponse({ status: 200, error: null });
    checkDatabaseResponse({ status: 400, error: { message: "521" } });
});
