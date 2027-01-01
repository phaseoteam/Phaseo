import type { QueryClient } from "@tanstack/react-query";
import { fetchFrontendModelHeader, fetchFrontendModelTimeline } from "@/lib/fetchers/frontend/fetchPublicCatalog";

// Share only the current public attempt. About owns its timeout and retries, and FAQ catches the first failure.
function sharePending<T>(read: (id: string) => Promise<T>) {
	const clients = new WeakMap<QueryClient, Map<string, Promise<T>>>();
	return (client: QueryClient, id: string): Promise<T> => {
		let pending = clients.get(client);
		if (!pending) {
			pending = new Map();
			clients.set(client, pending);
		}
		const current = pending.get(id);
		if (current) return current;
		const request = read(id).finally(() => pending.delete(id));
		pending.set(id, request);
		return request;
	};
}

export const publicTimeline = sharePending((id) => fetchFrontendModelTimeline(id));
export const publicHeader = sharePending((id) => fetchFrontendModelHeader(id, false));
