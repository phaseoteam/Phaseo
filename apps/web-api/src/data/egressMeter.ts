/**
 * Measures the response bytes this Worker receives from Supabase, to find what drives billed
 * egress. Supabase's logs carry no size for most responses, so each body is counted as it streams
 * through (no copy, no extra read) and totals are kept per incoming route, table or RPC and
 * method. They are written to private.supabase_egress_meter about once a minute per isolate.
 *
 * Kept in sync with apps/api/src/runtime/egress-meter.ts.
 */
type Totals = { route: string; target: string; method: string; calls: number; bytes: number };

const FLUSH_INTERVAL_MS = 60_000;
const MAX_KEYS = 2_000;

export type EgressMeter = {
	/** A fetch for Supabase clients that counts each response body. */
	fetch: typeof fetch;
	/** Totals since the last call, cleared; null when nothing is due or recorded. */
	takeIfDue(force?: boolean): Totals[] | null;
};

/** "<table>?select=<first 80 chars>" for REST reads, "rpc/<name>" for RPCs, the path otherwise. */
export function egressTarget(input: RequestInfo | URL): string {
	let url: URL;
	try {
		url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
	} catch {
		return "unknown";
	}
	const rest = url.pathname.match(/^\/rest\/v1\/(.+)$/);
	if (!rest) return url.pathname.replace(/\/[0-9a-f-]{32,36}(?=\/|$)/gi, "/:id").slice(0, 120);
	if (rest[1].startsWith("rpc/")) return rest[1].slice(0, 120);
	const select = url.searchParams.get("select");
	return select ? `${rest[1]}?select=${select.slice(0, 80)}` : rest[1];
}

export function createEgressMeter(currentRoute: () => string, now: () => number = Date.now): EgressMeter {
	let totals = new Map<string, Totals>();
	let lastFlush = now();

	const add = (route: string, target: string, method: string, bytes: number) => {
		const key = `${route}\u0000${target}\u0000${method}`;
		const entry = totals.get(key);
		if (entry) {
			entry.calls += 1;
			entry.bytes += bytes;
		} else if (totals.size < MAX_KEYS) {
			totals.set(key, { route, target, method, calls: 1, bytes });
		} else {
			const overflow = `${route}\u0000(other)\u0000${method}`;
			const other = totals.get(overflow) ?? { route, target: "(other)", method, calls: 0, bytes: 0 };
			other.calls += 1;
			other.bytes += bytes;
			totals.set(overflow, other);
		}
	};

	const meteredFetch: typeof fetch = async (input, init) => {
		const route = currentRoute();
		const target = egressTarget(input as RequestInfo | URL);
		const method = (init?.method ?? (input instanceof Request ? input.method : "GET")).toUpperCase();
		const response = await fetch(input, init);
		if (!response.body) {
			add(route, target, method, 0);
			return response;
		}
		let bytes = 0;
		const counted = response.body.pipeThrough(new TransformStream<Uint8Array, Uint8Array>({
			transform(chunk, controller) {
				bytes += chunk.byteLength;
				controller.enqueue(chunk);
			},
			flush() {
				add(route, target, method, bytes);
			},
		}));
		return new Response(counted, { status: response.status, statusText: response.statusText, headers: response.headers });
	};

	return {
		fetch: meteredFetch,
		takeIfDue(force = false) {
			if (totals.size === 0 || (!force && now() - lastFlush < FLUSH_INTERVAL_MS)) return null;
			const rows = [...totals.values()];
			totals = new Map();
			lastFlush = now();
			return rows;
		},
	};
}
