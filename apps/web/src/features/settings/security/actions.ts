import { createServerFn } from "@tanstack/react-start";
import { serverMutation } from "@/lib/serverFn/actionMiddleware";
import { getServerAccountContext } from "@/lib/fetchers/internal/serverAccountContext";
import { fetchAccountWebApi, WebApiError } from "@/lib/web-api/client";

export type BulkKeyActionInput =
	| { action: "pause" | "revoke" }
	| { action: "set_monthly_spend_limit"; monthlyCostNanos: number }
	| { action: "set_expiry"; expiresAt: string }
	| { action: "set_storage_locations"; storageLocations: string[] };

export type BulkKeyActionResult =
	| { ok: true; changed: string[]; skipped: number }
	| { ok: false; status: number | null; message: string | null };

// Server action errors are masked in production, so failures are returned.
/** Chosen keys by id, or every live key stored in one place (pause and revoke only). */
export type BulkKeySelection = { keyIds: string[] } | { storageLocation: string };

export const bulkUpdateKeysAction = createServerFn({ method: "POST" })
	.middleware([serverMutation])
	.validator((input: { workspaceId: string; selection: BulkKeySelection; input: BulkKeyActionInput }) => input)
	.handler(async ({ data: { workspaceId, selection, input } }): Promise<BulkKeyActionResult> => {
		try {
			const { accessToken } = await getServerAccountContext();
			if (!accessToken) return { ok: false, status: 401, message: null };
			const result = await fetchAccountWebApi<{ changed: string[]; skipped: number }>("/api/account/settings/key-security/bulk", accessToken, {
				method: "POST",
				body: JSON.stringify({ ...input, ...selection, workspaceId }),
			});
			return { ok: true, ...result };
		} catch (error) {
			return error instanceof WebApiError
				? { ok: false, status: error.status, message: error.detail ?? null }
				: { ok: false, status: null, message: null };
		}
	});

export type KeySpikeMode = "pause" | "alert" | "off";

export type KeySpikeEvent = {
	id: string;
	key_id: string;
	key_name: string | null;
	key_prefix: string | null;
	key_status: string | null;
	action: "alert" | "paused";
	recent_nanos: number;
	baseline_nanos: number;
	fired_at: string;
};

export type KeySpikeProtection = { workspaceId: string; canManage: boolean; mode: KeySpikeMode; events: KeySpikeEvent[] };

export const getKeySpikeProtectionAction = createServerFn({ method: "POST" })
	.middleware([serverMutation])
	.validator((input: { workspaceId: string }) => input)
	.handler(async ({ data: { workspaceId } }): Promise<{ ok: true; data: KeySpikeProtection } | { ok: false }> => {
		try {
			const { accessToken } = await getServerAccountContext();
			if (!accessToken) return { ok: false };
			const data = await fetchAccountWebApi<KeySpikeProtection>(`/api/account/settings/key-security/spike-protection?workspaceId=${encodeURIComponent(workspaceId)}`, accessToken);
			return { ok: true, data };
		} catch {
			return { ok: false };
		}
	});

export const setKeySpikeProtectionAction = createServerFn({ method: "POST" })
	.middleware([serverMutation])
	.validator((input: { workspaceId: string; mode: KeySpikeMode }) => input)
	.handler(async ({ data: { workspaceId, mode } }): Promise<{ ok: boolean }> => {
		try {
			const { accessToken } = await getServerAccountContext();
			if (!accessToken) return { ok: false };
			await fetchAccountWebApi("/api/account/settings/key-security/spike-protection", accessToken, {
				method: "PUT",
				body: JSON.stringify({ workspaceId, mode }),
			});
			return { ok: true };
		} catch {
			return { ok: false };
		}
	});
