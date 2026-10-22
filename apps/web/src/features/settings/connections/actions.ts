import { createServerFn } from "@tanstack/react-start";
import { serverMutation } from "@/lib/serverFn/actionMiddleware";
import { getServerAccountContext } from "@/lib/fetchers/internal/serverAccountContext";
import { fetchAccountWebApi, WebApiError } from "@/lib/web-api/client";
import { mcpConnectionsFlag } from "@/lib/flags";

export type StartConnectionResult =
	| { ok: true; mode: "authorize"; authorizationUrl: string }
	| { ok: true; mode: "connected"; label: string }
	| { ok: false; message: string | null };

const BASE = "/api/account/settings/connections";

async function account(): Promise<{ accessToken: string; workspaceId: string }> {
	if (!(await mcpConnectionsFlag().catch(() => false))) throw new WebApiError(BASE, 404);
	const { accessToken, workspaceId } = await getServerAccountContext();
	if (!accessToken) throw new WebApiError(BASE, 401);
	if (!workspaceId) throw new WebApiError(BASE, 400, "Select a workspace first");
	return { accessToken, workspaceId };
}

// Server function errors are masked in production, so failures are returned.
function failureMessage(error: unknown): string | null {
	return error instanceof WebApiError && error.detail && !/^[a-z_]+$/.test(error.detail) ? error.detail : null;
}

export const startConnection = createServerFn({ method: "POST" })
	.middleware([serverMutation])
	.validator((input: { serverUrl: string; name: string }) => input)
	.handler(async ({ data: { serverUrl, name } }): Promise<StartConnectionResult> => {
		try {
			const context = await account();
			const result = await fetchAccountWebApi<{ mode: "authorize" | "connected"; authorizationUrl?: string; label: string }>(
				`${BASE}/start`,
				context.accessToken,
				{ method: "POST", body: JSON.stringify({ workspaceId: context.workspaceId, serverUrl, name }) },
			);
			if (result.mode === "authorize" && result.authorizationUrl) return { ok: true, mode: "authorize", authorizationUrl: result.authorizationUrl };
			return { ok: true, mode: "connected", label: result.label };
		} catch (error) {
			return { ok: false, message: failureMessage(error) };
		}
	});

export const disconnectConnection = createServerFn({ method: "POST" })
	.middleware([serverMutation])
	.validator((connectionId: string) => connectionId)
	.handler(async ({ data: connectionId }): Promise<{ ok: boolean }> => {
		try {
			const context = await account();
			await fetchAccountWebApi<{ success: true }>(
				`${BASE}/${encodeURIComponent(connectionId)}?workspaceId=${encodeURIComponent(context.workspaceId)}`,
				context.accessToken,
				{ method: "DELETE" },
			);
			return { ok: true };
		} catch {
			return { ok: false };
		}
	});
