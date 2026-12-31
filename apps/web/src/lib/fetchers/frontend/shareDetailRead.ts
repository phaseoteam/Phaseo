import { getCurrentRequest } from "@/lib/start/request-context";

// SEO and page queries run independently during SSR. Share only identical
// public reads for this request, leaving browser freshness to React Query.
export function shareDetailRead<T>(load: (id: string) => Promise<T>) {
	const reads = new WeakMap<Request, Map<string, Promise<T>>>();
	return (id: string): Promise<T> => {
		const request = getCurrentRequest();
		if (!request) return load(id);
		let entries = reads.get(request);
		if (!entries) {
			entries = new Map();
			reads.set(request, entries);
		}
		const existing = entries.get(id);
		if (existing) return existing;
		const pending = load(id);
		entries.set(id, pending);
		// Each caller owns its fallback. A later section can retry a failed read.
		void pending.catch(() => entries.delete(id));
		return pending;
	};
}
