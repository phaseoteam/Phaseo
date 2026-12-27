import type { InternalAuthStatus } from "@/lib/fetchers/internal/authTypes";
import { getBrowserAccessToken } from "@/lib/fetchers/internal/accountAuthClient";
import { fetchAccountWebApi } from "@/lib/web-api/client";

// One status check per load, using the same session as the restricted requests.
// The API still authorises every read independently.
export async function catalogueViewer(options: { accessToken?: string | null; signal?: AbortSignal }) {
	const accessToken = options.accessToken === undefined ? await getBrowserAccessToken() : options.accessToken;
	// Only the development proxy can authenticate a browser request without a bearer.
	if (options.accessToken === null || (!accessToken && process.env.NODE_ENV !== "development")) {
		return { accessToken, isAdmin: Promise.resolve(false) };
	}
	const isAdmin = fetchAccountWebApi<InternalAuthStatus>("/api/account/auth/status", accessToken, { signal: options.signal })
		.then(status => status.signedIn === true && status.isAdmin === true)
		.catch(error => {
			if (options.signal?.aborted || error?.name === "AbortError") throw error;
			return false;
		});
	return { accessToken, isAdmin };
}

export async function fetchAuthenticatedPrivateModels<T>(
	shape: "page" | "table",
	options: {
		signal?: AbortSignal;
		accessToken?: string | null;
		workspaceId?: string | null;
		viewer?: Awaited<ReturnType<typeof catalogueViewer>>;
	} = {},
): Promise<T[]> {
	const { accessToken, isAdmin } = options.viewer ?? await catalogueViewer(options);
	const read = async (scope?: "admin"): Promise<T[]> => {
		try {
			const query = new URLSearchParams({ shape });
			if (options.workspaceId) query.set("workspaceId", options.workspaceId);
			if (scope) query.set("scope", scope);
			const payload = await fetchAccountWebApi<{ private_catalogue?: boolean; models?: T[] }>(
				`/api/account/private-models/catalog?${query.toString()}`,
				accessToken,
				{ signal: options.signal },
			);
			return payload.private_catalogue === true && Array.isArray(payload.models) ? payload.models : [];
		} catch (error) {
			if (error instanceof Error && error.name === "AbortError") throw error;
			// The public catalogue is also used signed out. Authentication failures
			// and the admin-only scope must not make it unavailable.
			return [];
		}
	};

	const [workspaceModels, adminModels] = await Promise.all([read(), isAdmin.then(allowed => allowed ? read("admin") : [])]);
	const byIdentity = new Map<string, T>();
	for (const model of [...adminModels, ...workspaceModels]) {
		const value = model as { id?: unknown; model_id?: unknown; modelId?: unknown; endpoint?: unknown };
		const modelId = String(value?.model_id ?? value?.modelId ?? "").trim();
		const identity = shape === "table"
			? String(value?.id ?? JSON.stringify([modelId, value?.endpoint ?? ""]))
			: modelId;
		if (modelId && !byIdentity.has(identity)) byIdentity.set(identity, model);
	}
	return [...byIdentity.values()];
}
