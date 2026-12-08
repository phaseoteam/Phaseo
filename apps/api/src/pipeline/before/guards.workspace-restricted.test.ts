import { beforeEach, describe, expect, it, vi } from "vitest";
import { guardContext } from "./guards";
import { fetchGatewayContext } from "./context";
import { contextSchema } from "./schemas";

vi.mock("./context", () => ({
	fetchGatewayContext: vi.fn(),
}));

const fetchGatewayContextMock = vi.mocked(fetchGatewayContext);

// The request-context RPC payload for a restricted workspace, as private.gateway_context_access
// and public.gateway_fetch_request_context_without_workspace_budget return it.
function restrictedPayload(overrides: Record<string, unknown> = {}) {
	return {
		workspace_id: "team_restricted",
		resolved_model: "phaseo/free",
		key_ok: { ok: false, mode: "first_party", reason: "workspace_restricted" },
		// Everything else would admit the request: the restriction alone must refuse it.
		key_limit_ok: { ok: true },
		credit_ok: { ok: true, balance_nanos: 5_000_000_000 },
		providers: [],
		pricing: {},
		...overrides,
	};
}

function guard(model: string) {
	return guardContext({
		workspaceId: "team_restricted",
		apiKeyId: "key_restricted",
		endpoint: "chat.completions",
		capability: "text.generate",
		model,
		requestId: "req_restricted_1",
	});
}

describe("guardContext for restricted workspaces", () => {
	beforeEach(() => {
		fetchGatewayContextMock.mockReset();
	});

	it("parses the SQL refusal without losing its reason", () => {
		const parsed = contextSchema.parse(restrictedPayload());
		expect(parsed.key.ok).toBe(false);
		expect(parsed.key.reason).toBe("workspace_restricted");
	});

	it.each(["phaseo/free", "openai/gpt-5"])("refuses %s with a stable 403 workspace_restricted", async (model) => {
		fetchGatewayContextMock.mockResolvedValue(contextSchema.parse(restrictedPayload({ resolved_model: model })) as any);

		const result = await guard(model);

		expect(result.ok).toBe(false);
		if (result.ok) return;
		expect(result.response.status).toBe(403);
		const payload = await result.response.json();
		expect(payload).toMatchObject({
			code: "workspace_restricted",
			error: { code: "workspace_restricted", type: "permission_error" },
			reason: "workspace_restricted",
			status_code: 403,
			error_type: "user",
			request_id: "req_restricted_1",
			workspace_id: "team_restricted",
		});
		expect(payload.error.message).toContain("under review");
	});

	it("keeps the generic 401 for other key refusals", async () => {
		fetchGatewayContextMock.mockResolvedValue(contextSchema.parse(restrictedPayload({
			key_ok: { ok: false, reason: "key_invalid" },
		})) as any);

		const result = await guard("openai/gpt-5");

		expect(result.ok).toBe(false);
		if (result.ok) return;
		expect(result.response.status).toBe(401);
		expect((await result.response.json()).error.code).toBe("unauthorised");
	});
});
