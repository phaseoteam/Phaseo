// Purpose: Customer request quotas (requests per minute, free-model requests per day).
// Why: Admission must never add latency to the request path.
// How: Requests are admitted immediately and counted exactly by the scope's
//      CustomerRateLimit Durable Object in the background. When the object
//      reports the scope exhausted, this isolate remembers the denial until the
//      window frees up and rejects later requests locally with the 429 contract.
//      A few requests already in flight at the boundary may exceed the limit.
//      The daily free-model allowance is stricter: an isolate that has no recent
//      headroom for a scope (a cold isolate, or one near the limit) awaits the
//      object before admitting, so an exhausted scope cannot get one free request
//      through on every isolate it reaches.
//      Workspace rate limit policies reuse the minute contract per policy scope
//      for requests per minute; tokens per minute are charged after each
//      request completes, and an exhausted token allowance is replayed locally
//      the same way. See core/rate-limit-policies.ts.
//      Two policy settings trade that latency for exactness. A concurrency
//      limit holds a slot in the scope's object for each request in flight,
//      so admission awaits the object; the slot is released when the response
//      finishes, and frees itself after CONCURRENCY_LEASE_TTL_MS if that release
//      is lost. A strict policy awaits its request and token checks too, and
//      rejects the request when the object cannot answer instead of admitting it.
import { captureBackgroundDispatcher, dispatchBackground, ensureRuntimeForBackground, getBindingsIfConfigured } from "@/runtime/env";
import { awaitShared } from "@core/shared-wait";
import type { GatewayBindings } from "@/runtime/env.types";
import { err, json } from "@pipeline/before/http";
import { withErrorObject } from "@core/error-object";
import type { PriceCard } from "@pipeline/pricing/types";
import { isFreePriceCard } from "@pipeline/pricing/free";
import { readCustomerLimits } from "@core/customer-rate-limit-tiers";

export const DEFAULT_CUSTOMER_LIMITS = { requestsPerMinute: 25, freeRequestsPerDay: 1500 };
export type CustomerLimits = typeof DEFAULT_CUSTOMER_LIMITS;
export type CustomerScope = { workspaceId: string; userId?: string | null };
export type CustomerQuotaKind = "minute" | "free-day";
type PolicyQuotaKind = CustomerQuotaKind | "tokens";
export type CustomerAdmission = {
	allowed: boolean;
	limit: number;
	remaining: number;
	/** Seconds until a slot frees up; also set when `allowed` consumed the last slot. */
	retryAfterSeconds: number;
};

export function customerScopeKey(scope: CustomerScope): string {
	return `customer-quota:v1:${scope.workspaceId}:${scope.userId || "workspace"}`;
}

/**
 * The free-model daily allowance belongs to the user, across every workspace they use,
 * so creating workspaces does not multiply it. Requests without a user fall back to the
 * workspace scope. The per-minute limit stays per workspace and user.
 */
export function freeDayScopeKey(scope: CustomerScope): string {
	return scope.userId ? `customer-quota:v1:user:${scope.userId}` : customerScopeKey(scope);
}

function quotaScopeKey(scope: CustomerScope, kind: CustomerQuotaKind): string {
	return kind === "free-day" ? freeDayScopeKey(scope) : customerScopeKey(scope);
}

export function parseCustomerLimits(value: unknown): CustomerLimits {
	if (value == null) return { ...DEFAULT_CUSTOMER_LIMITS };
	if (typeof value !== "object" || Array.isArray(value)) throw new Error("invalid_customer_limits");
	const row = value as Record<string, unknown>;
	const limits = { ...DEFAULT_CUSTOMER_LIMITS };
	for (const key of ["requestsPerMinute", "freeRequestsPerDay"] as const) {
		if (row[key] === undefined) continue;
		if (typeof row[key] !== "number" || !Number.isSafeInteger(row[key]) || row[key] <= 0) {
			throw new Error("invalid_customer_limits");
		}
		limits[key] = row[key];
	}
	return limits;
}

type CustomerStub = {
	admit(scopeKey: string, kind: CustomerQuotaKind, admissionId: string, limits: Partial<CustomerLimits>): Promise<CustomerAdmission>;
	chargeTokens(scopeKey: string, tokens: number, tokensPerMinute: number): Promise<CustomerAdmission>;
	peekTokens(scopeKey: string, tokensPerMinute: number): Promise<CustomerAdmission>;
	acquireConcurrency(scopeKey: string, leaseId: string, limit: number, ttlMs: number): Promise<CustomerAdmission>;
	releaseConcurrency(scopeKey: string, leaseId: string): Promise<void>;
	releaseFreeDay(scopeKey: string, admissionId: string): Promise<void>;
};

const MAX_DENIALS = 10_000;
const MAX_ADMISSIONS = 10_000;
/** Fallback attempts of one request reuse its admission ID within this window. */
const ADMISSION_MEMORY_MS = 10 * 60_000;
/**
 * `until` is how long this isolate replays the denial without asking the counter; `retryAt`, when
 * set, is the later time the 429 tells the caller to retry at.
 */
type Denial = { until: number; limit: number; retryAt?: number; topUpRaisesTo?: number };
/**
 * The limits counted for a workspace, plus what a first paid top-up would raise its
 * free-model allowance to while it has none (only for the 429's advice; never counted).
 */
type WorkspaceLimits = CustomerLimits & { topUpRaisesTo?: number };
/**
 * A free-day denial is replayed locally for at most this long, then the counter is asked again
 * with the workspace's current limits. The allowance can rise mid-day (a first paid top-up lifts
 * the reduced allowance), and a denial that lasted until midnight would hide that.
 */
export const FREE_DAY_DENIAL_RECHECK_MS = 60_000;
/** `${kind}|${scopeKey}` -> remembered denial. Insertion-ordered for eviction. */
const denials = new Map<string, Denial>();
/** `${kind}|${scopeKey}|${admissionId}` -> expiry of an admission already counted here. */
const admissions = new Map<string, number>();
const MAX_HEADROOM = 10_000;
/** Free-day headroom reported by the counter is trusted locally for this long. */
const FREE_DAY_HEADROOM_MS = 60_000;
/** Below this many remaining free requests every admission asks the counter. */
const FREE_DAY_HEADROOM_MARGIN = 20;
/** After this long without an answer the counter counts as unavailable. */
const FREE_DAY_ADMIT_TIMEOUT_MS = 2_000;
/**
 * How long a free-model request waits for the counter before using a provisional slot. A warm
 * counter answered in 16 ms on 11-04; a new scope's cold one took 1,162 ms.
 */
export const FREE_DAY_ADMIT_DEADLINE_MS = 100;
/**
 * Provisional free-day admissions per user, per isolate, per UTC day. Each
 * one is still counted; a slot is returned only when the counter confirms it was within quota,
 * so at most this many requests per user per isolate per day can exceed the allowance.
 */
export const FREE_DAY_PROVISIONAL_PER_DAY = 2;
/**
 * Free-day admissions per scope, per isolate, per UTC day, while the counter is unavailable (an
 * error or no answer within FREE_DAY_ADMIT_TIMEOUT_MS). Once they are used up, free-model
 * requests get a 503 with Retry-After until the counter answers again. A slot comes back when a
 * late answer confirms the admission was within quota.
 */
export const FREE_DAY_OUTAGE_PER_DAY = 50;
/** Retry-After for a free-model request refused because the counter is unavailable. */
const FREE_DAY_OUTAGE_RETRY_AFTER_SECONDS = 30;
const DAY_MS = 86_400_000;
type DayBudget = { day: number; used: number };
/**
 * scopeKey -> provisional and outage free-day slots in use today in this isolate. Keyed on the
 * user, like the counter, so more workspaces do not multiply either allowance.
 */
const provisionalBudgets = new Map<string, DayBudget>();
const outageBudgets = new Map<string, DayBudget>();
type Headroom = { remaining: number; until: number };
/** scopeKey -> free-day slots this isolate may still admit without asking the counter. */
const freeDayHeadroom = new Map<string, Headroom>();
/** What the counter last reported for a policy scope, for approximate rate-limit headers. */
export type PolicyQuotaReport = CustomerAdmission & { at: number; admissionId: string };
const policyReports = new Map<string, PolicyQuotaReport>();
/** The same, for a policy scope's token allowance. */
const policyTokenReports = new Map<string, PolicyQuotaReport>();
let missingBindingReported = false;

function remember<V>(map: Map<string, V>, key: string, value: V, max: number): void {
	map.delete(key);
	map.set(key, value);
	while (map.size > max) map.delete(map.keys().next().value!);
}

function activeDenial(key: string, now: number): Denial | null {
	const denial = denials.get(key);
	if (!denial) return null;
	if (denial.until > now) return denial;
	denials.delete(key);
	return null;
}

export function __resetCustomerQuotaStateForTests(): void {
	denials.clear();
	admissions.clear();
	freeDayHeadroom.clear();
	provisionalBudgets.clear();
	outageBudgets.clear();
	policyReports.clear();
	policyTokenReports.clear();
	missingBindingReported = false;
}

export function __customerQuotaStateSizeForTests(): { denials: number; admissions: number } {
	return { denials: denials.size, admissions: admissions.size };
}

/** Records what the counter reported for a scope: a denial to replay locally, or free-day headroom. */
function noteAdmission(kind: PolicyQuotaKind, scopeKey: string, admission: CustomerAdmission, topUpRaisesTo?: number): void {
	if (!admission.allowed || (admission.remaining <= 0 && admission.retryAfterSeconds > 0)) {
		const now = Date.now();
		const retryAt = now + Math.max(1, admission.retryAfterSeconds) * 1000;
		const denial: Denial = kind === "free-day"
			? { until: Math.min(retryAt, now + FREE_DAY_DENIAL_RECHECK_MS), limit: admission.limit, retryAt, topUpRaisesTo }
			: { until: retryAt, limit: admission.limit };
		remember(denials, `${kind}|${scopeKey}`, denial, MAX_DENIALS);
	}
	if (kind === "free-day") {
		remember(freeDayHeadroom, scopeKey, { remaining: admission.remaining, until: Date.now() + FREE_DAY_HEADROOM_MS }, MAX_HEADROOM);
	}
}

/**
 * `topUpRaisesTo` is set only when the workspace has no paid top-up yet and its first one
 * would raise the allowance (the workspace's own resolved paid allowance, never an override).
 */
function freeDayLimitDescription(limit: number, retryAfterSeconds: number, topUpRaisesTo?: number): string {
	const head = `Phaseo free-model daily limit reached. This user has reached their daily allowance of ${limit} free-model requests, shared across all free models. The allowance resets at 00:00 UTC.`;
	if (topUpRaisesTo !== undefined && topUpRaisesTo > limit) {
		return `${head} This workspace hasn't made a paid top-up yet: its first one raises the allowance to ${topUpRaisesTo.toLocaleString("en-US")} free-model requests a day, within a few minutes. Or retry after ${retryAfterSeconds} seconds, or choose a paid model.`;
	}
	return `${head} Retry after ${retryAfterSeconds} seconds, choose a paid model, or ask your workspace administrator to request a higher limit.`;
}

function quotaExceeded(args: { requestId: string; kind: CustomerQuotaKind }, limit: number, retryAfterSeconds: number, topUpRaisesTo?: number): Response {
	const response = err(args.kind === "free-day" ? "phaseo_free_model_limit_exceeded" : "key_limit_exceeded", {
		request_id: args.requestId,
		error_origin: args.kind === "free-day" ? "gateway" : "user",
		reason: args.kind === "minute" ? "customer_requests_per_minute" : "free_requests_per_day",
		description: args.kind === "minute"
			? `This user and workspace have reached their limit of ${limit} requests per minute. Retry after ${retryAfterSeconds} seconds.`
			: freeDayLimitDescription(limit, retryAfterSeconds, topUpRaisesTo),
	});
	response.headers.set("Retry-After", String(retryAfterSeconds));
	return response;
}

/** A free-model request refused because the free-day counter is unavailable and the outage allowance is used up. */
function freeQuotaUnavailable(args: { requestId: string }): Response {
	const status = 503;
	const response = json(withErrorObject({
		error: "gateway_error",
		status_code: status,
		error_type: "system",
		error_origin: "gateway",
		request_id: args.requestId,
		generation_id: args.requestId,
		reason: "free_model_quota_unavailable",
		description: `Phaseo could not check this user's free-model daily allowance. Retry after ${FREE_DAY_OUTAGE_RETRY_AFTER_SECONDS} seconds, or choose a paid model.`,
	}, status), status);
	response.headers.set("Retry-After", String(FREE_DAY_OUTAGE_RETRY_AFTER_SECONDS));
	return response;
}

/**
 * With CUSTOMER_RATE_LIMIT_LADDER_ENABLED off, every scope keeps the legacy
 * defaults. When on, the workspace's published trust-ladder tier (or active
 * override) applies, and an unpublished workspace is treated as `new`.
 */
async function customerLimitsFor(bindings: GatewayBindings, workspaceId: string): Promise<WorkspaceLimits> {
	if (bindings.CUSTOMER_RATE_LIMIT_LADDER_ENABLED !== "true") return { ...DEFAULT_CUSTOMER_LIMITS };
	const { requestsPerMinute, freeRequestsPerDay, unpaid, paidFreeRequestsPerDay } = await readCustomerLimits(
		workspaceId, bindings.CUSTOMER_RATE_LIMIT_LADDER, bindings.CUSTOMER_RATE_LIMIT_SELF_SERVE_RAISES_ENABLED === "true",
	);
	return unpaid === true ? { requestsPerMinute, freeRequestsPerDay, topUpRaisesTo: paidFreeRequestsPerDay } : { requestsPerMinute, freeRequestsPerDay };
}

/** The limits the counter enforces, without the advice-only fields. */
function enforcedLimits({ topUpRaisesTo: _advice, ...limits }: Partial<WorkspaceLimits>): Partial<CustomerLimits> {
	return limits;
}

function countInBackground(bindings: GatewayBindings, scopeKey: string, args: {
	admissionId: string;
	kind: CustomerQuotaKind;
	limits: () => Promise<Partial<WorkspaceLimits>>;
	onCounted?: (admission: CustomerAdmission) => void;
	/** Where this isolate remembers the result, when it differs from the counter's scope. */
	localKey?: string;
}): void {
	const namespace = bindings.CUSTOMER_RATE_LIMITS!;
	// The request may finish (and release its runtime) before counting does.
	const release = ensureRuntimeForBackground();
	dispatchBackground((async () => {
		try {
			const limits = await args.limits();
			const stub = namespace.getByName(scopeKey) as unknown as CustomerStub;
			const admission = await stub.admit(scopeKey, args.kind, args.admissionId, enforcedLimits(limits));
			noteAdmission(args.kind, args.localKey ?? scopeKey, admission, limits.topUpRaisesTo);
			args.onCounted?.(admission);
		} catch (error) {
			// Fail open: the request was already admitted.
			console.warn("customer_rate_limit_count_failed", {
				kind: args.kind,
				error: error instanceof Error ? error.message : String(error),
			});
		} finally {
			release();
		}
	})());
}

/**
 * Where a free-day admission spent its time, filled in by guardFreeRouteQuota for the response
 * timeline. Each field is set only when that step ran; ms as measured, not rounded.
 */
export type FreeQuotaTiming = {
	/** Answered from this isolate's headroom, with no awaited call. */
	local?: boolean;
	/** Admitted from a provisional slot after FREE_DAY_ADMIT_DEADLINE_MS; the counter answers later. */
	provisional?: boolean;
	/** Admitted from the outage allowance because the counter was unavailable. */
	outage?: boolean;
	/** Reading the workspace's customer limits. */
	limitsMs?: number;
	/** The customer rate-limit Durable Object's admit call (after the limits were read). */
	counterMs?: number;
	/** The whole awaited admission, capped by FREE_DAY_ADMIT_TIMEOUT_MS. */
	waitMs?: number;
};

type QuotaArgs = CustomerScope & {
	requestId: string;
	admissionId: string;
	kind: CustomerQuotaKind;
	internal?: boolean;
	timing?: FreeQuotaTiming;
};

type QuotaCheck =
	| { decided: Response | null }
	| { bindings: GatewayBindings; scopeKey: string; localKey: string; admissionKey: string; now: number };

/** The local decisions shared by every quota kind; never waits on the counter. */
function checkLocally(args: QuotaArgs): QuotaCheck {
	if (args.internal) return { decided: null };
	const bindings = getBindingsIfConfigured();
	// Unit fixtures and local tools may run without Worker bindings.
	if (!bindings || bindings.CUSTOMER_RATE_LIMITS_ENABLED !== "true") return { decided: null };
	const now = Date.now();
	const scopeKey = quotaScopeKey(args, args.kind);
	// The free-day counter is shared by all of a user's workspaces, but each workspace can allow a
	// different number, so this isolate remembers denials and headroom per workspace.
	const localKey = args.kind === "free-day" ? `${scopeKey}|${args.workspaceId}` : scopeKey;
	const admissionKey = `${args.kind}|${localKey}|${args.admissionId}`;
	// A fallback attempt of a request that was already admitted and counted.
	// (Minute admissions happen once per HTTP request; see customer-quota.ts.)
	if ((admissions.get(admissionKey) ?? 0) > now) return { decided: null };
	const denial = activeDenial(`${args.kind}|${localKey}`, now);
	if (denial) return { decided: quotaExceeded(args, denial.limit, Math.max(1, Math.ceil(((denial.retryAt ?? denial.until) - now) / 1000)), denial.topUpRaisesTo) };
	if (!bindings.CUSTOMER_RATE_LIMITS) {
		if (!missingBindingReported) console.error("customer_rate_limit_binding_missing");
		missingBindingReported = true;
		return { decided: null };
	}
	return { bindings, scopeKey, localKey, admissionKey, now };
}

/**
 * Admits immediately unless this isolate already knows the scope is over its
 * limit, in which case it returns the 429 response. Never waits on the counter.
 */
export function guardCustomerQuota(args: QuotaArgs): Response | null {
	const check = checkLocally(args);
	if (!("bindings" in check)) return check.decided;
	if (args.kind === "free-day") remember(admissions, check.admissionKey, check.now + ADMISSION_MEMORY_MS, MAX_ADMISSIONS);
	countInBackground(check.bindings, check.scopeKey, { ...args, localKey: check.localKey, limits: () => customerLimitsFor(check.bindings, args.workspaceId) });
	return null;
}

/**
 * Admits a free-model request. Uses local headroom when the counter recently
 * reported plenty left; otherwise awaits the counter so an exhausted scope is
 * rejected on its first request to each isolate. While the counter is
 * unavailable, admits up to FREE_DAY_OUTAGE_PER_DAY per scope per isolate per
 * day, then refuses with a 503.
 */
async function guardFreeDayQuota(args: QuotaArgs): Promise<Response | null> {
	const check = checkLocally(args);
	if (!("bindings" in check)) return check.decided;
	const { bindings, scopeKey, localKey, admissionKey, now } = check;
	const known = freeDayHeadroom.get(localKey);
	if (known && known.until > now && known.remaining > FREE_DAY_HEADROOM_MARGIN) {
		known.remaining -= 1;
		remember(admissions, admissionKey, now + ADMISSION_MEMORY_MS, MAX_ADMISSIONS);
		countInBackground(bindings, scopeKey, { ...args, localKey, limits: () => customerLimitsFor(bindings, args.workspaceId) });
		if (args.timing) args.timing.local = true;
		return null;
	}
	const timing = args.timing;
	const waitStartedAt = performance.now();
	let answered = false;
	// Every answer is recorded, also one that arrives after this request moved on, so a denial
	// or fresh headroom reaches the next request in this isolate.
	let topUpRaisesTo: number | undefined;
	const counterCall = (async () => {
		const limitsStartedAt = performance.now();
		const limits = await customerLimitsFor(bindings, args.workspaceId);
		if (timing && !answered) timing.limitsMs = performance.now() - limitsStartedAt;
		const counterStartedAt = performance.now();
		topUpRaisesTo = limits.topUpRaisesTo;
		const stub = bindings.CUSTOMER_RATE_LIMITS!.getByName(scopeKey) as unknown as CustomerStub;
		const admission = await stub.admit(scopeKey, args.kind, args.admissionId, enforcedLimits(limits));
		if (timing && !answered) timing.counterMs = performance.now() - counterStartedAt;
		noteAdmission(args.kind, localKey, admission, topUpRaisesTo);
		return admission;
	})();
	let counted = await awaitShared(counterCall, FREE_DAY_ADMIT_DEADLINE_MS);
	if (!counted.settled && takeDaySlot(provisionalBudgets, scopeKey, now, FREE_DAY_PROVISIONAL_PER_DAY)) {
		// A counter that is starting up (a new scope's object took 1.1 s on 11-04) does not hold the
		// request: admit it from this isolate's small provisional budget. The counter still counts
		// it in the background; the slot comes back only if the counter confirms it was in quota.
		answered = true;
		if (timing) {
			timing.waitMs = performance.now() - waitStartedAt;
			timing.provisional = true;
		}
		remember(admissions, admissionKey, Date.now() + ADMISSION_MEMORY_MS, MAX_ADMISSIONS);
		settleDaySlot(provisionalBudgets, scopeKey, counterCall);
		return null;
	}
	if (!counted.settled) counted = await awaitShared(counterCall, FREE_DAY_ADMIT_TIMEOUT_MS - FREE_DAY_ADMIT_DEADLINE_MS);
	answered = true;
	if (timing) timing.waitMs = performance.now() - waitStartedAt;
	if (!counted.settled) {
		const admitted = takeDaySlot(outageBudgets, scopeKey, Date.now(), FREE_DAY_OUTAGE_PER_DAY);
		console.warn("customer_rate_limit_count_failed", {
			kind: args.kind,
			error: "free_day_admit_unavailable",
			outcome: admitted ? "outage_admitted" : "outage_refused",
		});
		if (!admitted) {
			releaseIfCountedLate(bindings, scopeKey, args.admissionId, counterCall);
			return freeQuotaUnavailable(args);
		}
		if (timing) timing.outage = true;
		remember(admissions, admissionKey, Date.now() + ADMISSION_MEMORY_MS, MAX_ADMISSIONS);
		settleDaySlot(outageBudgets, scopeKey, counterCall);
		return null;
	}
	if (!counted.value.allowed) {
		return quotaExceeded(args, counted.value.limit, Math.max(1, counted.value.retryAfterSeconds), topUpRaisesTo);
	}
	remember(admissions, admissionKey, Date.now() + ADMISSION_MEMORY_MS, MAX_ADMISSIONS);
	return null;
}

/** Takes one of this isolate's free-day slots (provisional or outage) for the scope, if any is left today. */
function takeDaySlot(budgets: Map<string, DayBudget>, key: string, now: number, perDay: number): boolean {
	const day = Math.floor(now / DAY_MS);
	const budget = budgets.get(key);
	const used = budget && budget.day === day ? budget.used : 0;
	if (used >= perDay) return false;
	remember(budgets, key, { day, used: used + 1 }, MAX_HEADROOM);
	return true;
}

/**
 * Keeps the counter call alive after the request moved on, and returns the slot only when the
 * counter confirms the admission was within quota. A denial, an error or no answer keeps the
 * slot used until the next UTC day, which is what bounds the overshoot.
 */
function settleDaySlot(budgets: Map<string, DayBudget>, key: string, counterCall: Promise<CustomerAdmission>): void {
	const day = Math.floor(Date.now() / DAY_MS);
	const release = ensureRuntimeForBackground();
	dispatchBackground(counterCall.then(
		(admission) => {
			const budget = budgets.get(key);
			if (admission.allowed && budget && budget.day === day && budget.used > 0) budget.used -= 1;
		},
		(error) => {
			console.warn("customer_rate_limit_count_failed", {
				kind: "free-day",
				error: error instanceof Error ? error.message : String(error),
			});
		},
	).finally(release));
}

/**
 * A request refused with a 503 while its counter call was still running: if the counter later
 * admits it, take that admission back, so a request that never ran is not counted.
 */
function releaseIfCountedLate(bindings: GatewayBindings, scopeKey: string, admissionId: string, counterCall: Promise<CustomerAdmission>): void {
	const release = ensureRuntimeForBackground();
	dispatchBackground(counterCall.then(async (admission) => {
		if (!admission.allowed) return;
		const stub = bindings.CUSTOMER_RATE_LIMITS!.getByName(scopeKey) as unknown as CustomerStub;
		await stub.releaseFreeDay(scopeKey, admissionId);
	}, () => {
		// The counter failed: nothing was counted, and the failure was already logged.
	}).catch((error) => {
		console.warn("customer_rate_limit_count_failed", {
			kind: "free-day-release",
			error: error instanceof Error ? error.message : String(error),
		});
	}).finally(release));
}

export async function guardFreeRouteQuota(args: CustomerScope & {
	requestId: string;
	admissionId: string;
	pricingCard: PriceCard | null | undefined;
	internal?: boolean;
	testingMode?: boolean;
	/** Filled in with where the admission spent its time (response timeline). */
	timing?: FreeQuotaTiming;
}): Promise<Response | null> {
	if (args.testingMode || !isFreePriceCard(args.pricingCard)) return null;
	return guardFreeDayQuota({ ...args, kind: "free-day" });
}

/** A workspace rate limit policy allowance (see core/rate-limit-policies.ts). */
export type PolicyQuotaScope = {
	scopeKey: string;
	requestsPerMinute: number | null;
	tokensPerMinute: number | null;
	concurrentRequests?: number | null;
	/** Await the request and token checks, and reject when the counter cannot answer. */
	strict?: boolean;
};
export type PolicyQuotaDenial = {
	scope: PolicyQuotaScope;
	/** "unavailable": a strict policy's counter did not answer in time. */
	kind: "requests" | "tokens" | "concurrent_requests" | "unavailable";
	limit: number;
	retryAfterSeconds: number;
};

/** How long admission waits for a counter that must answer first (concurrency, strict policies). */
const POLICY_AWAIT_TIMEOUT_MS = 2_000;
/** A concurrency slot whose release is lost (a crashed isolate, a dropped call) frees itself after this long. */
export const CONCURRENCY_LEASE_TTL_MS = 15 * 60_000;

/**
 * The concurrency slots one HTTP request holds, keyed by policy scope. The
 * entrypoint creates it, every attempt of the request (provider and model
 * fallbacks) acquires into it, and the entrypoint releases it once the
 * response has been delivered. Requests without one are not limited by
 * concurrency, because nothing would release their slots.
 */
export type ConcurrencyLeases = {
	held: Map<string, string>;
	released: boolean;
	/**
	 * Captured when a slot is taken and when the response is wrapped: the body
	 * can finish after the request's runtime has been cleared, when neither the
	 * bindings nor the request's waitUntil can be looked up any more.
	 */
	namespace?: GatewayBindings["CUSTOMER_RATE_LIMITS"];
	dispatch?: (promise: Promise<unknown>) => void;
};

export function createConcurrencyLeases(): ConcurrencyLeases {
	return { held: new Map(), released: false };
}

/**
 * Returns `response` with the request's concurrency slots released once it
 * has been delivered: when its body has been read to the end or cancelled by
 * the client, or straight away when it has no body. Responses of requests
 * that hold no slot are returned unchanged.
 */
export function releaseConcurrencyAfter(response: Response, leases: ConcurrencyLeases): Response {
	if (!leases.held.size || !response.body || response.status === 101) {
		releaseConcurrencyLeases(leases);
		return response;
	}
	// Still inside the request here; the body may finish after its runtime is cleared.
	leases.dispatch = captureBackgroundDispatcher();
	const reader = response.body.getReader();
	const body = new ReadableStream<Uint8Array>({
		async pull(controller) {
			try {
				const { done, value } = await reader.read();
				if (done) {
					releaseConcurrencyLeases(leases);
					controller.close();
				} else {
					controller.enqueue(value);
				}
			} catch (error) {
				releaseConcurrencyLeases(leases);
				controller.error(error);
			}
		},
		async cancel(reason) {
			releaseConcurrencyLeases(leases);
			await reader.cancel(reason);
		},
	});
	return new Response(body, { status: response.status, statusText: response.statusText, headers: response.headers });
}

/** Releases every slot the request holds, in the background. Safe to call more than once. */
export function releaseConcurrencyLeases(leases: ConcurrencyLeases | null | undefined): void {
	if (!leases || leases.released) return;
	leases.released = true;
	if (!leases.held.size) return;
	const namespace = leases.namespace ?? getBindingsIfConfigured()?.CUSTOMER_RATE_LIMITS;
	const held = [...leases.held];
	leases.held.clear();
	if (!namespace) {
		console.warn("customer_rate_limit_release_failed", { error: "binding_unavailable" });
		return;
	}
	(leases.dispatch ?? dispatchBackground)(Promise.all(held.map(async ([scopeKey, leaseId]) => {
		try {
			await (namespace.getByName(scopeKey) as unknown as CustomerStub).releaseConcurrency(scopeKey, leaseId);
		} catch (error) {
			// The lease expires on its own after CONCURRENCY_LEASE_TTL_MS.
			console.warn("customer_rate_limit_release_failed", { error: error instanceof Error ? error.message : String(error) });
		}
	})));
}

/** Bindings that enforce rate limit policies, or null when enforcement is off or unavailable. */
export function policyQuotaBindings(): GatewayBindings | null {
	const bindings = getBindingsIfConfigured();
	if (!bindings || bindings.RATE_LIMIT_POLICIES_ENABLED !== "true") return null;
	if (!bindings.CUSTOMER_RATE_LIMITS) {
		if (!missingBindingReported) console.error("customer_rate_limit_binding_missing");
		missingBindingReported = true;
		return null;
	}
	return bindings;
}

export function policyQuotaReport(scopeKey: string, kind: "requests" | "tokens" = "requests"): PolicyQuotaReport | null {
	return (kind === "tokens" ? policyTokenReports : policyReports).get(scopeKey) ?? null;
}

function tokenReporter(scopeKey: string, admissionId: string) {
	return (admission: CustomerAdmission) => {
		noteAdmission("tokens", scopeKey, admission);
		remember(policyTokenReports, scopeKey, { ...admission, at: Date.now(), admissionId }, MAX_DENIALS);
	};
}

function tokensInBackground(bindings: GatewayBindings, scopeKey: string, call: (stub: CustomerStub) => Promise<CustomerAdmission>, onCounted: (admission: CustomerAdmission) => void): void {
	const release = ensureRuntimeForBackground();
	dispatchBackground((async () => {
		try {
			onCounted(await call(bindings.CUSTOMER_RATE_LIMITS!.getByName(scopeKey) as unknown as CustomerStub));
		} catch (error) {
			console.warn("customer_rate_limit_count_failed", { kind: "tokens", error: error instanceof Error ? error.message : String(error) });
		} finally {
			release();
		}
	})());
}

/** Asks a scope's counter and returns its answer, or null when it did not answer in time. */
async function askCounter(bindings: GatewayBindings, scopeKey: string, call: (stub: CustomerStub) => Promise<CustomerAdmission>): Promise<CustomerAdmission | null> {
	const answer = await awaitShared(call(bindings.CUSTOMER_RATE_LIMITS!.getByName(scopeKey) as unknown as CustomerStub), POLICY_AWAIT_TIMEOUT_MS);
	if (answer.settled) return answer.value;
	console.warn("customer_rate_limit_count_failed", { kind: "awaited", error: "policy_counter_unavailable" });
	return null;
}

function refused(scope: PolicyQuotaScope, kind: PolicyQuotaDenial["kind"], admission: CustomerAdmission | null): PolicyQuotaDenial {
	return admission
		? { scope, kind, limit: admission.limit, retryAfterSeconds: Math.max(1, admission.retryAfterSeconds) }
		: { scope, kind: "unavailable", limit: 0, retryAfterSeconds: 1 };
}

/**
 * The checks of one scope that must be answered before admitting: a strict
 * policy's request and token allowances, and a concurrency slot. Returns the
 * first refusal. A counter that does not answer refuses only a strict policy;
 * otherwise the request is admitted (fails open).
 */
async function awaitScope(bindings: GatewayBindings, scope: PolicyQuotaScope, admissionId: string, leases: ConcurrencyLeases | null): Promise<PolicyQuotaDenial | null> {
	const checks: Array<Promise<PolicyQuotaDenial | null>> = [];
	const requestsPerMinute = scope.requestsPerMinute;
	if (scope.strict && requestsPerMinute != null) {
		checks.push(askCounter(bindings, scope.scopeKey, (stub) => stub.admit(scope.scopeKey, "minute", admissionId, { requestsPerMinute })).then((admission) => {
			if (admission) {
				noteAdmission("minute", scope.scopeKey, admission);
				remember(policyReports, scope.scopeKey, { ...admission, at: Date.now(), admissionId }, MAX_DENIALS);
			}
			return admission?.allowed ? null : refused(scope, "requests", admission);
		}));
	}
	const tokensPerMinute = scope.tokensPerMinute;
	if (scope.strict && tokensPerMinute != null) {
		checks.push(askCounter(bindings, scope.scopeKey, (stub) => stub.peekTokens(scope.scopeKey, tokensPerMinute)).then((admission) => {
			if (admission) tokenReporter(scope.scopeKey, admissionId)(admission);
			return admission?.allowed ? null : refused(scope, "tokens", admission);
		}));
	}
	const concurrentRequests = scope.concurrentRequests;
	if (concurrentRequests != null && leases && !leases.released) {
		// Recorded before asking, so a slot granted after the wait gave up is still released.
		leases.held.set(scope.scopeKey, admissionId);
		leases.namespace ??= bindings.CUSTOMER_RATE_LIMITS;
		leases.dispatch ??= captureBackgroundDispatcher();
		checks.push(askCounter(bindings, scope.scopeKey, (stub) => stub.acquireConcurrency(scope.scopeKey, admissionId, concurrentRequests, CONCURRENCY_LEASE_TTL_MS)).then((admission) => {
			if (admission?.allowed) return null;
			// A full scope holds nothing for this request; an unanswered one may, so it stays recorded.
			if (admission) leases.held.delete(scope.scopeKey);
			return admission || scope.strict ? refused(scope, "concurrent_requests", admission) : null;
		}));
	}
	for (const denial of await Promise.all(checks)) if (denial) return denial;
	return null;
}

/**
 * Admits a request against every applicable policy allowance. Non-strict
 * request and token limits keep the non-blocking contract of the customer
 * minute quota: a scope this isolate knows is exhausted rejects locally;
 * otherwise request allowances are counted in the background and token
 * allowances asked how much is left, so this isolate learns of exhaustion
 * caused elsewhere. Strict limits and concurrency slots are awaited first
 * (see awaitScope); nothing is counted in the background unless every scope
 * admitted the request, and a refused request gives back the slots it took.
 * A strict request count already taken by one scope is not given back when
 * another scope refuses. Fallback attempts of an admitted request (same
 * admission ID) are neither recounted nor rejected.
 */
export async function admitPolicyQuotas(args: { scopes: PolicyQuotaScope[]; admissionId: string; leases?: ConcurrencyLeases | null }): Promise<PolicyQuotaDenial | null> {
	const bindings = policyQuotaBindings();
	if (!bindings) return null;
	const now = Date.now();
	const uncounted: PolicyQuotaScope[] = [];
	for (const scope of args.scopes) {
		if ((admissions.get(`policy|${scope.scopeKey}|${args.admissionId}`) ?? 0) > now) continue;
		for (const [kind, limited] of [["minute", scope.requestsPerMinute], ["tokens", scope.tokensPerMinute]] as const) {
			if (limited == null) continue;
			const denial = activeDenial(`${kind}|${scope.scopeKey}`, now);
			if (denial) return { scope, kind: kind === "minute" ? "requests" : "tokens", limit: denial.limit, retryAfterSeconds: Math.max(1, Math.ceil((denial.until - now) / 1000)) };
		}
		uncounted.push(scope);
	}
	const awaited = uncounted.filter((scope) => scope.strict || (scope.concurrentRequests != null && args.leases));
	if (awaited.length) {
		const leases = args.leases ?? null;
		const denials = await Promise.all(awaited.map((scope) => awaitScope(bindings, scope, args.admissionId, leases)));
		const denial = denials.find(Boolean);
		if (denial) {
			// A refused request ends here (other models share its allowances), so its slots are given back.
			releaseConcurrencyLeases(leases);
			return denial;
		}
	}
	for (const scope of uncounted) {
		remember(admissions, `policy|${scope.scopeKey}|${args.admissionId}`, now + ADMISSION_MEMORY_MS, MAX_ADMISSIONS);
		// A strict scope's request and token allowances were already asked above.
		if (scope.strict) continue;
		const requestsPerMinute = scope.requestsPerMinute;
		if (requestsPerMinute != null) {
			countInBackground(bindings, scope.scopeKey, {
				admissionId: args.admissionId,
				kind: "minute",
				limits: async () => ({ requestsPerMinute }),
				onCounted: (admission) => remember(policyReports, scope.scopeKey, { ...admission, at: Date.now(), admissionId: args.admissionId }, MAX_DENIALS),
			});
		}
		const tokensPerMinute = scope.tokensPerMinute;
		if (tokensPerMinute != null) {
			tokensInBackground(bindings, scope.scopeKey, (stub) => stub.peekTokens(scope.scopeKey, tokensPerMinute), tokenReporter(scope.scopeKey, args.admissionId));
		}
	}
	return null;
}

/**
 * Charges a completed attempt's token usage to each token allowance that
 * applied to its request, in the background. Callers charge each attempt once. A later request on this isolate is then
 * rejected locally once an allowance is exhausted.
 */
export function chargePolicyTokens(args: { scopes: PolicyQuotaScope[]; admissionId: string; tokens: number }): void {
	const bindings = policyQuotaBindings();
	if (!bindings || !Number.isSafeInteger(args.tokens) || args.tokens <= 0) return;
	for (const scope of args.scopes) {
		const tokensPerMinute = scope.tokensPerMinute;
		if (tokensPerMinute == null) continue;
		tokensInBackground(bindings, scope.scopeKey, (stub) => stub.chargeTokens(scope.scopeKey, args.tokens, tokensPerMinute), tokenReporter(scope.scopeKey, args.admissionId));
	}
}
