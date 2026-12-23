export type AttemptSample = {attempt_number:number;success:boolean;v2_request_facts:{ service_tier_slug:string|null }};
export function attemptSummary(rows:AttemptSample[],tier:string) {
	const sample=rows.filter(row=>(row.v2_request_facts.service_tier_slug ?? "standard")===tier);
	if (sample.length<10) return null;
	const first=sample.filter(row=>row.attempt_number===1);
	const retries=sample.filter(row=>row.attempt_number>1);
	return { first:first.length, firstOk:first.filter(row=>row.success).length,
		retries:retries.length, retryOk:retries.filter(row=>row.success).length };
}


type Row = Record<string, unknown>;
const rows = (value: unknown): Row[] => Array.isArray(value) ? value.filter(item => item && typeof item === "object") : [];
const count = (value: unknown) => Number.isSafeInteger(Number(value)) && Number(value) > 0 ? Number(value) : 0;
const positive = (value: unknown) => Number.isFinite(Number(value)) && Number(value) > 0 ? Number(value) : null;
const hour = 3_600_000;

function current(row: Row, now: number) {
	return (row.effective_from == null || Date.parse(String(row.effective_from)) <= now)
		&& (row.effective_to == null || Date.parse(String(row.effective_to)) > now);
}

// One flat USD rate per million text tokens. Don't silently pick a volume band or a region.
export function textRates(rules: Row[], tier: string, now: number) {
	const rates = new Map<string, number>();
	for (const rule of rules) {
		if ((rule.pricing_plan ?? "standard") !== tier || rule.capability_id !== "text.generate" || !current(rule, now)) continue;
		const meter = String(rule.meter);
		const key = ["input_text_tokens", "input_tokens"].includes(meter) ? "input"
			: ["output_text_tokens", "output_tokens"].includes(meter) ? "output"
			: ["cached_read_text_tokens", "implicit_cached_input_text_tokens", "cached_read_tokens"].includes(meter) ? "cache" : null;
		if (!key) {
			if (["request", "requests"].includes(String(rule.unit))) return null;
			continue;
		}
		const unit = positive(rule.unit_size);
		const price = Number(rule.price_per_unit);
		if (rule.unit !== "token" || rule.currency !== "USD" || !unit || rule.price_per_unit == null || rule.price_per_unit === ""
			|| !Number.isFinite(price) || price < 0 || Number(rule.included_quantity ?? 0) !== 0
			|| [rule.match, rule.time_windows, rule.conditions].some(field => field != null && (!Array.isArray(field) || field.length))) return null;
		const rate = Number((price * (1_000_000 / unit)).toPrecision(15));
		if (!Number.isFinite(rate) || (rates.has(key) && rates.get(key) !== rate)) return null;
		rates.set(key, rate);
	}
	const input = rates.get("input");
	const output = rates.get("output");
	return input == null || output == null ? null : { input, output, cache: rates.get("cache") ?? null };
}

function hourly(health: Row | undefined, attempts: Row | undefined, end: number) {
	const index = (row?: Row) => new Map(rows(row?.buckets).map(bucket => [Date.parse(String(bucket.start)), bucket]));
	const finals = index(health);
	const tries = index(attempts);
	return Array.from({ length: 48 }, (_, i) => {
		const start = end - (48 - i) * hour;
		const attempt = tries.get(start);
		const final = finals.get(start);
		return {
			start, completed: count(final?.success_requests), requests: count(final?.requests),
			eligible: count(attempt?.eligible_attempts), succeeded: count(attempt?.success_attempts),
			unreachable: count(attempt?.reachability_failures), capacity: count(attempt?.capacity_failures),
			errors: count(attempt?.call_error_failures), limited: count(final?.rate_limited_requests),
		};
	});
}

function signal(health?: Row, attempts?: Row) {
	const n = count(attempts?.eligible_attempts);
	const ok = count(attempts?.success_attempts);
	const ttft = positive(health?.percentile_latency_ms);
	const speed = positive(health?.percentile_throughput);
	// Require a usable sample for every member of a simulation. Never substitute perfect health.
	if (!ttft || !speed || attempts?.success_attempts == null || attempts.capacity_failures == null || n < 10 || ok > n || count(health?.success_requests) < 10) return null;
	return { ttft, speed, failure: (n - ok) / n, capacity: Math.min(n - ok, count(attempts?.capacity_failures)) / n };
}

export function hubReport(slug: string, pricing: Row[], health: Row[], attempts: Row[], now: number, sample:AttemptSample[]=[]) {
	const end = Math.floor(now / hour) * hour;
	const offers = pricing.map(row => ({
		id: String((row.provider as Row)?.api_provider_id ?? ""),
		models: rows(row.provider_models), rules: rows(row.pricing_rules),
	})).filter(offer => offer.id && offer.id !== "stealth");
	const own = offers.find(row => row.id === slug);
	if (!own) return { asOf: now, end, tiers: [] };
	const tiers = [...new Set(own.models.map(model => String(model.service_tier ?? "standard")))].sort();
	return { asOf: now, end, tiers: tiers.map(tier => {
		const byProvider = (data: Row[]) => new Map(data.filter(row => row.service_tier === tier).map(row => [row.provider_id, row]));
		const finals = byProvider(health);
		const tries = byProvider(attempts);
		const h = finals.get(slug);
		const a = tries.get(slug);
		const models = (offer: typeof offers[number]) => offer.models.filter(m => (m.service_tier ?? "standard") === tier);
		const active = (model: Row) => model.is_active_gateway === true && ["active", "degraded"].includes(String(model.capability_status)) && current(model, now);
		const pool = offers.filter(offer => models(offer).some(m => active(m) && m.endpoint === "text.generate"));
		const peers = pool.flatMap(offer => {
			if (offer.id === slug) return [];
			const rates = textRates(offer.rules, tier, now);
			const stats = signal(finals.get(offer.id), tries.get(offer.id));
			return rates && stats ? [{ rates, ...stats }] : [];
		});
		const total = [...finals.values()].reduce((sum, row) => sum + count(row.success_requests), 0);
		const completed = count(h?.success_requests);
		const inputHour = count(h?.input_tokens_1h);
		const cachedHour = count(h?.cached_read_tokens_1h);
		return {
			tier, active: models(own).some(active), textActive: pool.includes(own),
			recent: attemptSummary(sample,tier), demand: total, inputTokens: h?.input_tokens == null ? null : count(h.input_tokens),
			outputTokens: h?.output_tokens == null ? null : count(h.output_tokens),
			cachedTokens: h?.cached_read_tokens == null ? null : count(h.cached_read_tokens),
			p95: positive(h?.p95_latency_ms),
			completed, share: total ? completed / total : null,
			ttft: positive(h?.percentile_latency_ms), speed: positive(h?.percentile_throughput),
			hours: hourly(h, a, end), signal: signal(h, a),
			cachePct1h: inputHour && h?.cached_read_tokens_1h != null && cachedHour <= inputHour ? Math.round(1000 * cachedHour / inputHour) / 10 : null,
			rates: textRates(own.rules, tier, now), peers, poolSize: pool.length,
			mix: completed && count(h?.input_tokens) && count(h?.output_tokens) && count(h?.requests)
				? { prompt: Math.max(1, Math.round(count(h?.input_tokens) / count(h?.requests))), output: Math.max(1, Math.round(count(h?.output_tokens) / count(h?.requests))) } : null,
		};
	}) };
}

export type HubReport = ReturnType<typeof hubReport>;
