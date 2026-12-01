import { createServerFn } from "@tanstack/react-start";
import { serverAction, serverMutation } from "@/lib/serverFn/actionMiddleware";
import { requireInternalAdmin } from "@/lib/auth/requireInternalAdmin";
import { getServerAccountContext } from "@/lib/fetchers/internal/serverAccountContext";
import { fetchInternalWebApi } from "@/lib/web-api/client";
import type { BlocklistDomain, WorkspaceRestrictionRow } from "./types";

// Server action errors are masked in production, so failures are returned. The raw error stays in the server
// log; the client gets no message and shows its translated fallback.
function failure(action: string, error: unknown) {
	console.error(`[internal/workspace-restrictions] ${action} failed`, error);
	return { ok: false as const, message: null };
}

export const searchWorkspaceRestrictions = createServerFn({ method: "POST" })
	.middleware([serverAction])
	.validator((input: { query: string }) => ({ query: String(input.query ?? "").trim().slice(0, 320) }))
	.handler(async ({ data }) => {
		await requireInternalAdmin();
		try {
			const { accessToken } = await getServerAccountContext();
			const query = data.query ? `?query=${encodeURIComponent(data.query)}` : "";
			const result = await fetchInternalWebApi<{ workspaces: WorkspaceRestrictionRow[] }>(`/api/internal/workspace-restrictions${query}`, accessToken);
			return { ok: true as const, workspaces: result.workspaces };
		} catch (error) {
			return failure("search", error);
		}
	});

export const setWorkspaceRestriction = createServerFn({ method: "POST" })
	.middleware([serverMutation])
	.validator((input: { workspaceId: string; restricted: boolean; reason: string }) => ({
		workspaceId: String(input.workspaceId ?? ""),
		restricted: input.restricted === true,
		reason: String(input.reason ?? "").trim().slice(0, 500),
	}))
	.handler(async ({ data }) => {
		await requireInternalAdmin();
		try {
			const { accessToken } = await getServerAccountContext();
			const result = await fetchInternalWebApi<{ changed: boolean; restrictedAt: string | null; gatewayInvalidationFailed: number }>(
				`/api/internal/workspace-restrictions/${encodeURIComponent(data.workspaceId)}`,
				accessToken,
				{ method: "POST", body: JSON.stringify({ restricted: data.restricted, reason: data.reason }) },
			);
			return { ok: true as const, ...result };
		} catch (error) {
			return failure("set restriction", error);
		}
	});

export const saveBlocklistDomain = createServerFn({ method: "POST" })
	.middleware([serverMutation])
	.validator((input: { domain: string; enabled: boolean; note?: string | null }) => ({
		domain: String(input.domain ?? "").trim().slice(0, 260),
		enabled: input.enabled === true,
		...(input.note === undefined ? {} : { note: input.note === null ? null : String(input.note).trim().slice(0, 500) }),
	}))
	.handler(async ({ data }) => {
		await requireInternalAdmin();
		try {
			const { accessToken } = await getServerAccountContext();
			const result = await fetchInternalWebApi<{ domain: BlocklistDomain }>(
				`/api/internal/signup-domain-blocklist/${encodeURIComponent(data.domain)}`,
				accessToken,
				{ method: "PUT", body: JSON.stringify({ enabled: data.enabled, ...("note" in data ? { note: data.note } : {}) }) },
			);
			return { ok: true as const, domain: result.domain };
		} catch (error) {
			return failure("save blocklist domain", error);
		}
	});
