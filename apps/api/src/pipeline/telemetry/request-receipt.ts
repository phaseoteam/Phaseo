// Epoch time at which the Worker received each request. Middleware such as the
// customer quota check authenticates before the pipeline timer exists; starting
// the timer here keeps that time inside Phaseo's measured overhead.
type Receipt = { at: number; spans?: Record<string, number> };
const receipts = new WeakMap<Request, Receipt>();

export function recordAdmission(req: Request, name: "auth_prepare" | "auth_lookup" | "auth_db" | "quota" | "route_init", ms: number) {
	const receipt = receipts.get(req);
	if (receipt) {
		const spans = receipt.spans ??= {};
		spans[name] = (spans[name] ?? 0) + ms;
	}
}

export function admissionSpans(req: Request) {
	return receipts.get(req)?.spans;
}

export function markRequestReceived(request: Request, at = Date.now()): void {
	receipts.set(request, { at });
}

export function requestReceivedAtMs(request: Request): number | undefined {
	return receipts.get(request)?.at;
}

/** Carries the receipt time onto a rebuilt request, such as a header-sanitized copy. */
export function inheritRequestReceipt(source: Request, target: Request): void {
	const at = receipts.get(source);
	if (at !== undefined) receipts.set(target, at);
}
