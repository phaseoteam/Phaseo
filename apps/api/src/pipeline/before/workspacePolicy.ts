import { normalizeProviderList } from "@/lib/config/providerAliases";
import { dispatchBackground, getCache, getSupabaseAdmin } from "@/runtime/env";
import { keyVersionToken } from "@/core/kv";
import { readSharedVersion, rememberSharedVersion, SHARED_VERSION_TTL_MS } from "@core/shared-version-cache";
import { readLocationCache, writeLocationCache } from "@core/tiered-cache";
import type { PriceCard } from "../pricing";
import type {
	ProviderCandidate,
	SensitiveInfoAction,
	SensitiveInfoRule,
	WorkspacePolicy,
} from "./types";
import { normalizeDynamicRouteConfig, type DynamicRoutePolicy } from "./dynamic-routes";

type ProviderRestrictionMode = "none" | "allowlist" | "blocklist";

export function isOptionalDynamicRouteSchemaUnavailable(error: unknown): boolean {
	if (!error || typeof error !== "object") return false;
	const record = error as Record<string, unknown>;
	const code = String(record.code ?? "").trim().toUpperCase();
	const message = [record.message, record.details, record.hint]
		.filter((value): value is string => typeof value === "string")
		.join(" ")
		.toLowerCase();
	const referencesDynamicRouteSchema =
		message.includes("gateway_dynamic_route_keys") ||
		message.includes("gateway_dynamic_routes");
	if (!referencesDynamicRouteSchema) return false;
	return (
		code === "42P01" ||
		code === "PGRST204" ||
		code === "PGRST205" ||
		message.includes("does not exist") ||
		message.includes("schema cache")
	);
}

type WorkspaceSettingsRow = {
	privacy_enable_paid_may_train?: boolean | null;
	privacy_enable_free_may_train?: boolean | null;
	privacy_enable_input_output_logging?: boolean | null;
	privacy_zdr_only?: boolean | null;
	privacy_enable_safety_retention?: boolean | null;
	privacy_zdr_allow_safety_retention?: boolean | null;
	provider_restriction_mode?: string | null;
	provider_restriction_provider_ids?: string[] | null;
	provider_restriction_enforce_allowed?: boolean | null;
	model_restriction_mode?: string | null;
	model_restriction_model_ids?: string[] | null;
};

type GuardrailRow = {
	id: string;
	privacy_enable_paid_may_train?: boolean | null;
	privacy_enable_free_may_train?: boolean | null;
	privacy_enable_input_output_logging?: boolean | null;
	privacy_zdr_only?: boolean | null;
	privacy_enable_safety_retention?: boolean | null;
	privacy_zdr_allow_safety_retention?: boolean | null;
	provider_restriction_mode?: string | null;
	provider_restriction_provider_ids?: string[] | null;
	provider_restriction_enforce_allowed?: boolean | null;
	model_restriction_mode?: string | null;
	allowed_api_model_ids?: string[] | null;
	prompt_injection_enabled?: boolean | null;
	prompt_injection_action?: string | null;
	sensitive_info_enabled?: boolean | null;
	sensitive_info_default_action?: string | null;
	sensitive_info_rules?: unknown;
};

const RESOLVE_KEY_GUARDRAILS_RPC = "resolve_key_guardrails";

/** PostgREST (PGRST202) or Postgres (42883) saying resolve_key_guardrails does not exist yet. */
function isMissingResolveKeyGuardrails(error: unknown): boolean {
	if (!error || typeof error !== "object") return false;
	const record = error as Record<string, unknown>;
	const code = String(record.code ?? "").trim().toUpperCase();
	const message = String(record.message ?? "").toLowerCase();
	return (code === "PGRST202" || code === "42883") && message.includes(RESOLVE_KEY_GUARDRAILS_RPC);
}

function guardrailIdsFrom(rows: unknown): string[] {
	return Array.isArray(rows)
		? rows.map((row: any) => String(row?.guardrail_id ?? "").trim()).filter(Boolean)
		: [];
}

const RESOLVE_PAGE_SIZE = 1000;
const GUARDRAIL_ID_BATCH = 200;

/**
 * Every guardrail id resolve_key_guardrails returns for the key. It returns one row per guardrail
 * and level, and PostgREST caps a response at 1,000 rows, so this pages until a short page.
 */
async function fetchResolvedGuardrailIds(
	supabase: ReturnType<typeof getSupabaseAdmin>,
	rpcArgs: Record<string, unknown>,
): Promise<{ data: string[]; error: null } | { data: null; error: { code?: string; message: string } }> {
	const ids: string[] = [];
	for (let from = 0; ; from += RESOLVE_PAGE_SIZE) {
		const result = await supabase
			.rpc(RESOLVE_KEY_GUARDRAILS_RPC, rpcArgs)
			.order("guardrail_id")
			.order("source_type")
			.order("source_id")
			.range(from, from + RESOLVE_PAGE_SIZE - 1);
		if (result.error) return { data: null, error: result.error };
		const page = Array.isArray(result.data) ? result.data : [];
		ids.push(...guardrailIdsFrom(page));
		if (page.length < RESOLVE_PAGE_SIZE) return { data: ids, error: null };
	}
}

const WORKSPACE_RESTRICTION_COLUMNS =
	"privacy_enable_paid_may_train,privacy_enable_free_may_train,privacy_enable_input_output_logging,privacy_zdr_only,privacy_enable_safety_retention,privacy_zdr_allow_safety_retention,provider_restriction_mode,provider_restriction_provider_ids,provider_restriction_enforce_allowed,model_restriction_mode,model_restriction_model_ids";

/**
 * The guardrails that apply to a key, and where the workspace-wide privacy and restriction rules
 * come from. Once the workspace baseline migration has run, those rules are the workspace baseline
 * guardrail, which resolve_key_guardrails returns with the rest (`workspaceSettings` is null). The
 * three-argument call only exists from that migration on, so while it is missing (code deployed
 * first) the rules are still read from workspace_settings as before, and the guardrails come from
 * the two-argument call, or the join tables before guardrail levels. A failed read throws, so the
 * request is refused rather than routed without the workspace's rules.
 */
async function fetchKeyGuardrailSources(
	supabase: ReturnType<typeof getSupabaseAdmin>,
	args: { workspaceId: string; apiKeyId: string; principalUserId: () => Promise<string> },
): Promise<{ guardrailIds: string[]; workspaceSettings: WorkspaceSettingsRow | null }> {
	const withBaseline = await fetchResolvedGuardrailIds(supabase, {
		p_workspace_id: args.workspaceId,
		p_key_id: args.apiKeyId,
		p_include_workspace_baseline: true,
	});
	if (!withBaseline.error) return { guardrailIds: withBaseline.data, workspaceSettings: null };
	if (!isMissingResolveKeyGuardrails(withBaseline.error)) {
		throw new Error(`key_guardrails_lookup_failed:${withBaseline.error.message}`);
	}

	const [settingsResult, levelsResult] = await Promise.all([
		supabase
			.from("workspace_settings")
			.select(WORKSPACE_RESTRICTION_COLUMNS)
			.eq("workspace_id", args.workspaceId)
			.maybeSingle(),
		fetchResolvedGuardrailIds(supabase, { p_workspace_id: args.workspaceId, p_key_id: args.apiKeyId }),
	]);
	if (settingsResult.error) {
		throw new Error(`workspace_settings_lookup_failed:${settingsResult.error.message}`);
	}
	if (levelsResult.error && !isMissingResolveKeyGuardrails(levelsResult.error)) {
		throw new Error(`key_guardrails_lookup_failed:${levelsResult.error.message}`);
	}
	const guardrailIds = levelsResult.error
		? await fetchLegacyKeyGuardrailIds(supabase, {
			workspaceId: args.workspaceId,
			apiKeyId: args.apiKeyId,
			principalUserId: await args.principalUserId(),
		})
		: levelsResult.data;
	return { guardrailIds, workspaceSettings: (settingsResult.data ?? null) as WorkspaceSettingsRow | null };
}

/**
 * The key and principal-member guardrails, read from the join tables that
 * resolve_key_guardrails replaces. Only used while that function is not deployed
 * yet (code released before its migration); remove with the join tables.
 */
async function fetchLegacyKeyGuardrailIds(
	supabase: ReturnType<typeof getSupabaseAdmin>,
	args: { workspaceId: string; apiKeyId: string; principalUserId: string },
): Promise<string[]> {
	const [keyGuardrailsResult, memberGuardrailsResult] = await Promise.all([
		supabase.from("key_guardrails").select("guardrail_id").eq("key_id", args.apiKeyId),
		args.principalUserId
			? supabase
				.from("workspace_member_guardrails")
				.select("guardrail_id")
				.eq("workspace_id", args.workspaceId)
				.eq("user_id", args.principalUserId)
			: Promise.resolve({ data: [], error: null }),
	]);
	if (keyGuardrailsResult.error) {
		throw new Error(`key_guardrails_lookup_failed:${keyGuardrailsResult.error.message}`);
	}
	if (memberGuardrailsResult.error) {
		throw new Error(`workspace_member_guardrails_lookup_failed:${memberGuardrailsResult.error.message}`);
	}
	return [...guardrailIdsFrom(keyGuardrailsResult.data), ...guardrailIdsFrom(memberGuardrailsResult.data)];
}

type ProviderHintSet = {
	only: string[];
	ignore: string[];
};

const WORKSPACE_POLICY_L1_TTL_MS = 30_000;
const WORKSPACE_POLICY_L1_MAX_ENTRIES = 2_000;
const WORKSPACE_POLICY_KV_PREFIX = "gateway:workspace-policy:v2";
// The cache key embeds the workspace and key versions, and every source table bumps one of
// them (control routes or the publication triggers), so a policy can live for a day.
const WORKSPACE_POLICY_KV_TTL_SECONDS = 86_400;
const WORKSPACE_POLICY_VERSION_PREFIX = "gateway:workspace-policy-version";
// Capped by the shared copy's absolute expiry (see shared-version-cache).
const WORKSPACE_POLICY_VERSION_L1_TTL_MS = SHARED_VERSION_TTL_MS;

type WorkspacePolicyL1Entry = {
	expiresAt: number;
	value: WorkspacePolicy;
};

const workspacePolicyL1 = new Map<string, WorkspacePolicyL1Entry>();
const workspacePolicyVersionL1 = new Map<string, { value: number; expiresAt: number }>();

export type WorkspacePolicyDiagnostics = {
	resolvedModel: string;
	allowedApiModels: string[];
	blockedApiModels?: string[];
	providerAllowlist: string[];
	providerAllowlistConfigured: boolean;
	providerBlocklist: string[];
	requestProviderOnly: string[];
	requestProviderIgnore: string[];
	privacyZdrOnly: boolean;
	privacyEnablePaidMayTrain: boolean | null;
	privacyEnableFreeMayTrain: boolean | null;
	privacyEnableInputOutputLogging: boolean | null;
	privacyEnableSafetyRetention?: boolean;
	privacyZdrAllowSafetyRetention?: boolean;
	droppedByPrivacy: Array<{
		providerId: string;
		reason:
			| "input_output_logging_disabled"
			| "safety_retention_disabled"
			| "paid_training_disabled"
			| "free_training_disabled"
			| "zdr_required"
			| "data_policy_unknown"
			| "data_policy_unverified";
		dataPolicyTier: string;
		dataPolicyConfidence: string;
		routeCostKind: "free" | "paid" | "unknown";
		capabilityPolicySource?: "provider" | "capability" | "capability_default";
		zdrEligibility?: "unknown" | "eligible" | "ineligible" | "conditional";
	}>;
	droppedProviders?: Array<{
		providerId: string;
		apiModelId: string | null;
		providerModelSlug: string | null;
		reason: string;
	}>;
	activeGuardrailIds: string[];
	beforeCount: number;
	afterCount: number;
};

function ttlWithJitter(baseMs: number): number {
	return baseMs + Math.floor(Math.random() * baseMs * 0.2);
}

function workspacePolicyVersionKey(workspaceId: string): string {
	return `${WORKSPACE_POLICY_VERSION_PREFIX}:${workspaceId}`;
}

function workspacePolicyCacheKey(workspaceId: string, apiKeyId: string, versionToken: string): string {
	return `${workspaceId}:${apiKeyId}:${versionToken}`;
}

function workspacePolicyKvKey(workspaceId: string, apiKeyId: string, versionToken: string): string {
	return `${WORKSPACE_POLICY_KV_PREFIX}:${workspaceId}:${apiKeyId}:${versionToken}`;
}

function readWorkspacePolicyVersionL1(workspaceId: string): number | null {
	const entry = workspacePolicyVersionL1.get(workspaceId);
	if (!entry) return null;
	if (entry.expiresAt <= Date.now()) {
		workspacePolicyVersionL1.delete(workspaceId);
		return null;
	}
	return entry.value;
}

function writeWorkspacePolicyVersionL1(workspaceId: string, value: number, expiresAt?: number): void {
	// Reads (expiresAt given) never lower a counter: one that started before a bump in this
	// isolate must not replace the bumped value.
	const current = workspacePolicyVersionL1.get(workspaceId);
	if (expiresAt !== undefined && current && current.expiresAt > Date.now() && current.value > value) return;
	workspacePolicyVersionL1.set(workspaceId, {
		value,
		expiresAt: Math.min(Date.now() + ttlWithJitter(WORKSPACE_POLICY_VERSION_L1_TTL_MS), expiresAt ?? Infinity),
	});
}

/**
 * Workspace-wide cache version. Also embedded in request-context cache keys,
 * so a single bump (control routes or the publication outbox drain)
 * invalidates every cached context of the workspace.
 *
 * Returns null when the counter cannot be read. Callers must then skip their
 * caches: entries stored under a guessed version could ignore earlier bumps.
 */
export async function getWorkspacePolicyVersionToken(workspaceId: string): Promise<string | null> {
	const cached = readWorkspacePolicyVersionL1(workspaceId);
	if (cached !== null) return `v${cached}`;

	try {
		// One location-wide copy; the isolate copy never outlives it (see shared-version-cache).
		const shared = await readSharedVersion(workspacePolicyVersionKey(workspaceId));
		writeWorkspacePolicyVersionL1(workspaceId, shared.value, shared.expiresAt);
		return `v${shared.value}`;
	} catch {
		return null;
	}
}

export async function bumpWorkspacePolicyVersion(workspaceId: string): Promise<number> {
	let current = 0;
	try {
		const raw = await getCache().get(workspacePolicyVersionKey(workspaceId), "text");
		const parsed = raw ? Number(raw) : 0;
		current = Number.isFinite(parsed) && parsed >= 0 ? Math.floor(parsed) : 0;
	} catch {
		current = 0;
	}
	// The read above can be up to a minute stale, so two bumps from different
	// locations could both write current + 1 and the second change would never
	// invalidate anything. A clock-based counter keeps each bump distinct.
	const next = Math.max(current + 1, Date.now());
	await getCache().put(workspacePolicyVersionKey(workspaceId), String(next));
	writeWorkspacePolicyVersionL1(workspaceId, next);
	rememberSharedVersion(workspacePolicyVersionKey(workspaceId), next);
	return next;
}

function isStringArrayOrNull(value: unknown): value is string[] | null {
	return value === null || (Array.isArray(value) && value.every((item) => typeof item === "string"));
}

function isWorkspacePolicyLike(value: unknown): value is WorkspacePolicy {
	if (!value || typeof value !== "object") return false;
	const policy = value as Partial<WorkspacePolicy>;
	return (
		isStringArrayOrNull(policy.providerAllowlist) &&
		isStringArrayOrNull(policy.providerBlocklist) &&
		isStringArrayOrNull(policy.allowedApiModels) &&
		isStringArrayOrNull(policy.blockedApiModels) &&
		(policy.promptInjectionAction === "flag" ||
			policy.promptInjectionAction === "redact" ||
			policy.promptInjectionAction === "block" ||
			policy.promptInjectionAction === null) &&
		Array.isArray(policy.promptInjectionGuardrailIds) &&
		policy.promptInjectionGuardrailIds.every((item) => typeof item === "string") &&
		Array.isArray(policy.sensitiveInfoRules) &&
		Array.isArray(policy.sensitiveInfoGuardrailIds) &&
		policy.sensitiveInfoGuardrailIds.every((item) => typeof item === "string") &&
		(policy.privacyEnablePaidMayTrain === undefined || typeof policy.privacyEnablePaidMayTrain === "boolean") &&
		(policy.privacyEnableFreeMayTrain === undefined || typeof policy.privacyEnableFreeMayTrain === "boolean") &&
		(policy.privacyEnableInputOutputLogging === undefined || typeof policy.privacyEnableInputOutputLogging === "boolean") &&
		(policy.privacyZdrOnly === undefined || typeof policy.privacyZdrOnly === "boolean") &&
		(policy.privacyEnableSafetyRetention === undefined || typeof policy.privacyEnableSafetyRetention === "boolean") &&
		(policy.privacyZdrAllowSafetyRetention === undefined || typeof policy.privacyZdrAllowSafetyRetention === "boolean") &&
		(policy.neverStoreContent === undefined || typeof policy.neverStoreContent === "boolean") &&
		typeof policy.enforceAllowed === "boolean" &&
		(policy.dynamicRoute === null || policy.dynamicRoute === undefined || typeof policy.dynamicRoute === "object") &&
		Array.isArray(policy.activeGuardrailIds) &&
		policy.activeGuardrailIds.every((item) => typeof item === "string")
	);
}

function cloneWorkspacePolicy(policy: WorkspacePolicy): WorkspacePolicy {
	return {
		providerAllowlist: policy.providerAllowlist ? [...policy.providerAllowlist] : null,
		providerBlocklist: policy.providerBlocklist ? [...policy.providerBlocklist] : null,
		allowedApiModels: policy.allowedApiModels ? [...policy.allowedApiModels] : null,
		blockedApiModels: policy.blockedApiModels ? [...policy.blockedApiModels] : null,
		promptInjectionAction: policy.promptInjectionAction ?? null,
		promptInjectionGuardrailIds: [...policy.promptInjectionGuardrailIds],
		sensitiveInfoRules: [...policy.sensitiveInfoRules],
		sensitiveInfoGuardrailIds: [...policy.sensitiveInfoGuardrailIds],
		privacyEnablePaidMayTrain: policy.privacyEnablePaidMayTrain ?? true,
		privacyEnableFreeMayTrain: policy.privacyEnableFreeMayTrain ?? true,
		privacyEnableInputOutputLogging: policy.privacyEnableInputOutputLogging ?? true,
		privacyZdrOnly: policy.privacyZdrOnly ?? false,
		privacyEnableSafetyRetention: policy.privacyEnableSafetyRetention ?? true,
		privacyZdrAllowSafetyRetention: policy.privacyZdrAllowSafetyRetention ?? false,
		neverStoreContent: policy.neverStoreContent ?? false,
		enforceAllowed: policy.enforceAllowed,
		activeGuardrailIds: [...policy.activeGuardrailIds],
		dynamicRoute: policy.dynamicRoute
			? { ...policy.dynamicRoute, config: normalizeDynamicRouteConfig(policy.dynamicRoute.config) }
			: null,
	};
}

function readWorkspacePolicyL1(workspaceId: string, apiKeyId: string, versionToken: string): WorkspacePolicy | null {
	const key = workspacePolicyCacheKey(workspaceId, apiKeyId, versionToken);
	const entry = workspacePolicyL1.get(key);
	if (!entry) return null;
	if (entry.expiresAt <= Date.now()) {
		workspacePolicyL1.delete(key);
		return null;
	}
	return cloneWorkspacePolicy(entry.value);
}

function writeWorkspacePolicyL1(
	workspaceId: string,
	apiKeyId: string,
	versionToken: string,
	value: WorkspacePolicy,
): void {
	const now = Date.now();
	for (const [key, entry] of workspacePolicyL1.entries()) {
		if (entry.expiresAt <= now) {
			workspacePolicyL1.delete(key);
		}
	}
	while (workspacePolicyL1.size >= WORKSPACE_POLICY_L1_MAX_ENTRIES) {
		const oldestKey = workspacePolicyL1.keys().next().value;
		if (!oldestKey) break;
		workspacePolicyL1.delete(oldestKey);
	}
	workspacePolicyL1.set(workspacePolicyCacheKey(workspaceId, apiKeyId, versionToken), {
		expiresAt: now + ttlWithJitter(WORKSPACE_POLICY_L1_TTL_MS),
		value: cloneWorkspacePolicy(value),
	});
}

function normalizeMode(value: unknown): ProviderRestrictionMode {
	const normalized = String(value ?? "")
		.trim()
		.toLowerCase();
	if (
		normalized === "allowlist" ||
		normalized === "blocklist" ||
		normalized === "none"
	) {
		return normalized;
	}
	return "none";
}

function normalizeStringList(values: string[] | null | undefined): string[] {
	if (!Array.isArray(values)) return [];
	return values
		.map((value) => String(value ?? "").trim())
		.filter(Boolean);
}

function normalizeAction(value: unknown): SensitiveInfoAction | null {
	const normalized = String(value ?? "")
		.trim()
		.toLowerCase();
	if (normalized === "flag" || normalized === "redact" || normalized === "block") {
		return normalized;
	}
	return null;
}

function actionRank(action: SensitiveInfoAction): number {
	if (action === "block") return 3;
	if (action === "redact") return 2;
	return 1;
}

function mostRestrictiveAction(
	current: SensitiveInfoAction | null,
	next: SensitiveInfoAction,
): SensitiveInfoAction {
	if (!current) return next;
	return actionRank(next) > actionRank(current) ? next : current;
}

function normalizeSensitiveInfoRule(
	value: unknown,
	defaultAction: SensitiveInfoAction,
): SensitiveInfoRule | null {
	if (!value || typeof value !== "object") return null;
	const raw = value as Record<string, unknown>;
	if (raw.enabled === false) return null;

	const id = String(raw.id ?? "").trim();
	if (!id) return null;

	const action = normalizeAction(raw.action) ?? defaultAction;
	const kind = String(raw.kind ?? "builtin").trim().toLowerCase();
	if (kind === "custom") {
		const name = String(raw.name ?? "").trim();
		const pattern = String(raw.pattern ?? "").trim();
		if (!name || !pattern) return null;
		const flags = typeof raw.flags === "string" && raw.flags.trim() ? raw.flags.trim() : null;
		return { id, kind: "custom", action, name, pattern, flags };
	}

	return { id: id as SensitiveInfoRule["id"], kind: "builtin", action } as SensitiveInfoRule;
}

function sensitiveInfoRuleKey(rule: SensitiveInfoRule): string {
	return `${rule.kind}:${rule.id}`;
}

function intersectAllowlistSets(
	current: Set<string> | null,
	values: string[],
): Set<string> | null {
	const next = new Set(values);
	if (!current) return next;
	return new Set([...current].filter((value) => next.has(value)));
}

function extractProviderHints(body: any): ProviderHintSet {
	const provider = body?.provider;
	if (!provider || typeof provider !== "object") {
		return { only: [], ignore: [] };
	}

	return {
		only: normalizeProviderList(Array.isArray((provider as any).only) ? (provider as any).only : []),
		ignore: normalizeProviderList(
			Array.isArray((provider as any).ignore) ? (provider as any).ignore : [],
		),
	};
}

/**
 * Whether a provider may serve the request under its `provider.only` and
 * `provider.ignore` and the workspace policy's provider allow and block lists,
 * as applyWorkspacePolicy filters them; for narrowing Auto's shortlist before
 * each candidate is checked.
 */
export function providerPermittedByPolicy(body: any, workspacePolicy: WorkspacePolicy | null): (providerId: string) => boolean {
	const hints = extractProviderHints(body);
	const only = hints.only.length ? new Set(hints.only) : null;
	const ignore = new Set(hints.ignore);
	const allow = workspacePolicy?.providerAllowlist ? new Set(workspacePolicy.providerAllowlist) : null;
	const block = new Set(workspacePolicy?.providerBlocklist ?? []);
	return (providerId) => (!allow || allow.has(providerId)) && !block.has(providerId)
		&& (!only || only.has(providerId)) && !ignore.has(providerId);
}

export function buildWorkspacePolicy(args: {
	globalSettings?: WorkspaceSettingsRow | null;
	guardrails?: GuardrailRow[];
	dynamicRoute?: DynamicRoutePolicy | null;
	neverStoreContent?: boolean;
}): WorkspacePolicy {
	let providerAllowlist: Set<string> | null = null;
	const providerBlocklist = new Set<string>();
	let allowedApiModels: Set<string> | null = null;
	const blockedApiModels = new Set<string>();
	const sensitiveInfoRules = new Map<string, SensitiveInfoRule>();
	const sensitiveInfoGuardrailIds: string[] = [];
	let promptInjectionAction: SensitiveInfoAction | null = null;
	const promptInjectionGuardrailIds: string[] = [];
	let privacyEnablePaidMayTrain = true;
	let privacyEnableFreeMayTrain = true;
	let privacyEnableInputOutputLogging = true;
	let privacyZdrOnly = false;
	let privacyEnableSafetyRetention = true;
	let privacyZdrAllowSafetyRetention = false;
	let enforceAllowed = false;

	privacyEnablePaidMayTrain = args.globalSettings?.privacy_enable_paid_may_train !== false;
	privacyEnableFreeMayTrain = args.globalSettings?.privacy_enable_free_may_train !== false;
	privacyEnableInputOutputLogging = args.globalSettings?.privacy_enable_input_output_logging !== false;
	privacyZdrOnly = args.globalSettings?.privacy_zdr_only === true;
	privacyEnableSafetyRetention = args.globalSettings?.privacy_enable_safety_retention !== false;
	privacyZdrAllowSafetyRetention = args.globalSettings?.privacy_zdr_allow_safety_retention === true;

	const globalMode = normalizeMode(args.globalSettings?.provider_restriction_mode);
	const globalProviderIds = normalizeProviderList(
		args.globalSettings?.provider_restriction_provider_ids ?? [],
	);
	if (globalMode === "allowlist") {
		providerAllowlist = intersectAllowlistSets(providerAllowlist, globalProviderIds);
	} else if (globalMode === "blocklist") {
		for (const providerId of globalProviderIds) {
			providerBlocklist.add(providerId);
		}
	}
	if (args.globalSettings?.provider_restriction_enforce_allowed) {
		enforceAllowed = true;
	}
	const globalModelMode = normalizeMode(args.globalSettings?.model_restriction_mode);
	const globalModelIds = normalizeStringList(args.globalSettings?.model_restriction_model_ids ?? []);
	if (globalModelMode === "allowlist") {
		allowedApiModels = intersectAllowlistSets(allowedApiModels, globalModelIds);
	} else if (globalModelMode === "blocklist") {
		for (const modelId of globalModelIds) blockedApiModels.add(modelId);
	}

	for (const guardrail of args.guardrails ?? []) {
		privacyEnablePaidMayTrain = privacyEnablePaidMayTrain && guardrail.privacy_enable_paid_may_train !== false;
		privacyEnableFreeMayTrain = privacyEnableFreeMayTrain && guardrail.privacy_enable_free_may_train !== false;
		privacyEnableInputOutputLogging = privacyEnableInputOutputLogging && guardrail.privacy_enable_input_output_logging !== false;
		privacyEnableSafetyRetention = privacyEnableSafetyRetention && guardrail.privacy_enable_safety_retention !== false;
		if (guardrail.privacy_zdr_only === true) {
			privacyZdrAllowSafetyRetention = (privacyZdrOnly ? privacyZdrAllowSafetyRetention : true)
				&& guardrail.privacy_zdr_allow_safety_retention === true;
		}
		privacyZdrOnly = privacyZdrOnly || guardrail.privacy_zdr_only === true;

		const mode = normalizeMode(guardrail.provider_restriction_mode);
		const providerIds = normalizeProviderList(
			guardrail.provider_restriction_provider_ids ?? [],
		);
		if (mode === "allowlist") {
			providerAllowlist = intersectAllowlistSets(providerAllowlist, providerIds);
		} else if (mode === "blocklist") {
			for (const providerId of providerIds) {
				providerBlocklist.add(providerId);
			}
		}

		const modelIds = normalizeStringList(guardrail.allowed_api_model_ids ?? []);
		const modelMode = normalizeMode(guardrail.model_restriction_mode);
		if (modelMode === "allowlist") {
			allowedApiModels = intersectAllowlistSets(allowedApiModels, modelIds);
		} else if (modelMode === "blocklist") {
			for (const modelId of modelIds) {
				blockedApiModels.add(modelId);
			}
		}
		if (guardrail.provider_restriction_enforce_allowed) {
			enforceAllowed = true;
		}
		if (guardrail.prompt_injection_enabled) {
			const action = normalizeAction(guardrail.prompt_injection_action) ?? "flag";
			promptInjectionAction = mostRestrictiveAction(promptInjectionAction, action);
			promptInjectionGuardrailIds.push(guardrail.id);
		}

		if (guardrail.sensitive_info_enabled) {
			const defaultAction = normalizeAction(guardrail.sensitive_info_default_action) ?? "flag";
			const rawRules = Array.isArray(guardrail.sensitive_info_rules)
				? guardrail.sensitive_info_rules
				: [];
			let includedRule = false;
			for (const rawRule of rawRules) {
				const rule = normalizeSensitiveInfoRule(rawRule, defaultAction);
				if (!rule) continue;
				includedRule = true;
				const key = sensitiveInfoRuleKey(rule);
				const existing = sensitiveInfoRules.get(key);
				if (existing) {
					sensitiveInfoRules.set(key, {
						...existing,
						action: mostRestrictiveAction(existing.action, rule.action),
					} as SensitiveInfoRule);
				} else {
					sensitiveInfoRules.set(key, rule);
				}
			}
			if (includedRule) {
				sensitiveInfoGuardrailIds.push(guardrail.id);
			}
		}
	}

	return {
		providerAllowlist:
			providerAllowlist ? [...providerAllowlist] : null,
		providerBlocklist:
			providerBlocklist.size > 0 ? [...providerBlocklist] : null,
		allowedApiModels:
			allowedApiModels ? [...allowedApiModels] : null,
		blockedApiModels: blockedApiModels.size > 0 ? [...blockedApiModels] : null,
		promptInjectionAction,
		promptInjectionGuardrailIds,
		sensitiveInfoRules: [...sensitiveInfoRules.values()],
		sensitiveInfoGuardrailIds,
		privacyEnablePaidMayTrain,
		privacyEnableFreeMayTrain,
		privacyEnableInputOutputLogging,
		privacyZdrOnly,
		privacyEnableSafetyRetention,
		privacyZdrAllowSafetyRetention: privacyZdrOnly && privacyZdrAllowSafetyRetention,
		neverStoreContent: args.neverStoreContent === true,
		enforceAllowed,
		activeGuardrailIds: (args.guardrails ?? []).map((guardrail) => guardrail.id),
		dynamicRoute: args.dynamicRoute ?? null,
	};
}

const GUARDRAIL_POLICY_COLUMNS =
	"id,privacy_enable_paid_may_train,privacy_enable_free_may_train,privacy_enable_input_output_logging,privacy_zdr_only,privacy_enable_safety_retention,privacy_zdr_allow_safety_retention,provider_restriction_mode,provider_restriction_provider_ids,provider_restriction_enforce_allowed,model_restriction_mode,allowed_api_model_ids,prompt_injection_enabled,prompt_injection_action,sensitive_info_enabled,sensitive_info_default_action,sensitive_info_rules";

/** The enabled guardrails with these ids. PostgREST returns at most 1,000 rows and long id lists overflow the URL, so this reads in batches. */
async function fetchEnabledGuardrails(
	supabase: ReturnType<typeof getSupabaseAdmin>,
	workspaceId: string,
	ids: string[],
): Promise<GuardrailRow[]> {
	const guardrailIds = [...new Set(ids)];
	const guardrails: GuardrailRow[] = [];
	for (let index = 0; index < guardrailIds.length; index += GUARDRAIL_ID_BATCH) {
		const guardrailsResult = await supabase
			.from("workspace_guardrails")
			.select(GUARDRAIL_POLICY_COLUMNS)
			.eq("workspace_id", workspaceId)
			.eq("enabled", true)
			.in("id", guardrailIds.slice(index, index + GUARDRAIL_ID_BATCH));

		if (guardrailsResult.error) {
			throw new Error(`workspace_guardrails_lookup_failed:${guardrailsResult.error.message}`);
		}

		guardrails.push(...((guardrailsResult.data ?? []) as GuardrailRow[]));
	}
	return guardrails;
}

const RESOLVE_MEMBER_GUARDRAILS_RPC = "resolve_member_guardrails";

/**
 * The rules a key this member creates with no department of its own (their Chat key) would get, before that key
 * exists: the workspace (including the baseline, which holds Settings, Privacy), the member's departments and the
 * member (resolve_member_guardrails). For the web's model access check when the member has no Chat key yet; once
 * they do, fetchWorkspacePolicy with that key is used, which also counts guardrails assigned to the key itself.
 * Not cached: it is read once per check, and a failed read throws rather than reporting no rules.
 */
export async function fetchMemberWorkspacePolicy(args: {
	workspaceId: string;
	userId: string;
}): Promise<WorkspacePolicy> {
	const supabase = getSupabaseAdmin();
	const ids: string[] = [];
	for (let from = 0; ; from += RESOLVE_PAGE_SIZE) {
		const result = await supabase
			.rpc(RESOLVE_MEMBER_GUARDRAILS_RPC, { p_workspace_id: args.workspaceId, p_user_id: args.userId })
			.order("guardrail_id")
			.order("source_type")
			.order("source_id")
			.range(from, from + RESOLVE_PAGE_SIZE - 1);
		if (result.error) throw new Error(`member_guardrails_lookup_failed:${result.error.message}`);
		const page = Array.isArray(result.data) ? result.data : [];
		ids.push(...guardrailIdsFrom(page));
		if (page.length < RESOLVE_PAGE_SIZE) break;
	}
	const guardrails = await fetchEnabledGuardrails(supabase, args.workspaceId, ids);
	return buildWorkspacePolicy({ globalSettings: null, guardrails, dynamicRoute: null, neverStoreContent: false });
}

export async function fetchWorkspacePolicy(args: {
	workspaceId: string;
	apiKeyId: string;
}): Promise<WorkspacePolicy> {
	const [workspaceVersionToken, apiKeyVersionToken] = await Promise.all([
		getWorkspacePolicyVersionToken(args.workspaceId),
		keyVersionToken("id", args.apiKeyId, { useL1Cache: true, l1TtlMs: SHARED_VERSION_TTL_MS }),
	]);
	// Without both counters a cached policy could predate a change, so read the source of truth.
	const versionToken = workspaceVersionToken && apiKeyVersionToken
		? `${workspaceVersionToken}:${apiKeyVersionToken}`
		: null;
	const cached = versionToken ? readWorkspacePolicyL1(args.workspaceId, args.apiKeyId, versionToken) : null;
	if (cached) return cached;

	const kvKey = versionToken ? workspacePolicyKvKey(args.workspaceId, args.apiKeyId, versionToken) : null;
	// The key embeds both version tokens, so a shared copy can never outlive a change.
	// A fresh isolate reads the location copy (~1-5 ms) before KV (5-300 ms).
	if (versionToken && kvKey) {
		for (const layer of ["location", "kv"] as const) {
			try {
				const raw = layer === "location" ? await readLocationCache(kvKey) : await getCache().get(kvKey, "text");
				if (!raw) continue;
				const parsed = JSON.parse(raw);
				if (!isWorkspacePolicyLike(parsed)) continue;
				writeWorkspacePolicyL1(args.workspaceId, args.apiKeyId, versionToken, parsed);
				if (layer === "kv") writeLocationCache(kvKey, raw, WORKSPACE_POLICY_KV_TTL_SECONDS);
				return cloneWorkspacePolicy(parsed);
			} catch {
				// Ignore cache read failures and use the next layer or the source of truth.
			}
		}
	}

	const supabase = getSupabaseAdmin();
	// resolve_key_guardrails returns the enabled guardrails assigned to the workspace (including the
	// workspace baseline, which holds the Settings, Privacy rules), the key's departments, its
	// principal member (oauth_user_id, else created_by, even after they leave) and the key itself.
	// Assignment, guardrail and department membership changes queue a workspace publication
	// (database triggers), whose drain bumps the workspace version token above.
	const keyLookup = Promise.resolve(supabase
		.from("keys")
		.select("created_by,oauth_user_id,never_store_content")
		.eq("id", args.apiKeyId)
		.eq("workspace_id", args.workspaceId)
		.maybeSingle());
	const keyRow = async () => {
		const result = await keyLookup;
		if (result.error) throw new Error(`key_principal_lookup_failed:${result.error.message}`);
		return result.data;
	};
	const [keyData, sources, routeLinkResult] = await Promise.all([
		keyRow(),
		fetchKeyGuardrailSources(supabase, {
			workspaceId: args.workspaceId,
			apiKeyId: args.apiKeyId,
			principalUserId: async () => {
				const key = await keyRow();
				return String(key?.oauth_user_id ?? key?.created_by ?? "").trim();
			},
		}),
		supabase
			.from("gateway_dynamic_route_keys")
			.select("route_id")
			.eq("key_id", args.apiKeyId)
			.maybeSingle(),
	]);

	if (routeLinkResult.error) {
		if (isOptionalDynamicRouteSchemaUnavailable(routeLinkResult.error)) {
			console.warn("[fetchWorkspacePolicy] dynamic_route_schema_unavailable", {
				workspaceId: args.workspaceId,
				code: routeLinkResult.error.code ?? null,
			});
		} else {
			throw new Error(`dynamic_route_link_lookup_failed:${routeLinkResult.error.message}`);
		}
	}

	const routeId = String(routeLinkResult.data?.route_id ?? "").trim();
	const guardrailsPromise = fetchEnabledGuardrails(supabase, args.workspaceId, sources.guardrailIds);
	const routeLookup = routeId ? fetchLinkedRoute(supabase, args.workspaceId, routeId) : null;
	// Observe early route rejections even if guardrails fail. Await the original promise
	// second so guardrail failures still take precedence without waiting for the route.
	routeLookup?.catch(() => undefined);
	const guardrails = await guardrailsPromise;

	let dynamicRoute: DynamicRoutePolicy | null = null;
	if (routeLookup) {
		const routeResult = await routeLookup;
		if (routeResult.error) {
			if (isOptionalDynamicRouteSchemaUnavailable(routeResult.error)) {
				console.warn("[fetchWorkspacePolicy] dynamic_route_schema_unavailable", {
					workspaceId: args.workspaceId,
					code: routeResult.error.code ?? null,
				});
			} else {
				throw new Error(`dynamic_route_lookup_failed:${routeResult.error.message}`);
			}
		}
		if (!routeResult.error && routeResult.data && routeResult.data.status === "active" && routeResult.data.deployed_version) {
			dynamicRoute = {
				id: routeResult.data.id,
				name: routeResult.data.name,
				version: Number(routeResult.data.deployed_version) || 1,
				config: normalizeDynamicRouteConfig(routeResult.data.config),
			};
		}
	}

	const policy = buildWorkspacePolicy({
		// Only set before the workspace baseline migration; afterwards the baseline is in `guardrails`.
		globalSettings: sources.workspaceSettings,
		guardrails,
		dynamicRoute,
		neverStoreContent: keyData?.never_store_content === true,
	});
	if (versionToken && kvKey) {
		writeWorkspacePolicyL1(args.workspaceId, args.apiKeyId, versionToken, policy);
		const raw = JSON.stringify(policy);
		writeLocationCache(kvKey, raw, WORKSPACE_POLICY_KV_TTL_SECONDS);
		dispatchBackground(getCache().put(kvKey, raw, { expirationTtl: WORKSPACE_POLICY_KV_TTL_SECONDS }));
	}
	return policy;
}

async function fetchLinkedRoute(supabase: ReturnType<typeof getSupabaseAdmin>, workspaceId: string, routeId: string) {
	return supabase
		.from("gateway_dynamic_routes")
		.select("id,name,version,deployed_version,config,status")
		.eq("id", routeId)
		.eq("workspace_id", workspaceId)
		.maybeSingle();
}

export function applyWorkspacePolicy(args: {
	providers: ProviderCandidate[];
	resolvedModel: string;
	body: any;
	workspacePolicy: WorkspacePolicy | null;
}):
	| {
			ok: true;
			providers: ProviderCandidate[];
			diagnostics: WorkspacePolicyDiagnostics;
	  }
	| {
			ok: false;
			reason: "model_not_allowed" | "no_providers";
			diagnostics: WorkspacePolicyDiagnostics;
	  } {
	const workspacePolicy = args.workspacePolicy;
	const hints = extractProviderHints(args.body);
	// The workspace-wide rules are in workspacePolicy (the workspace baseline guardrail, or the
	// workspace_settings seed before its migration), combined with the key's other guardrails.
	const effectivePrivacy = {
		privacyEnablePaidMayTrain: workspacePolicy?.privacyEnablePaidMayTrain !== false,
		privacyEnableFreeMayTrain: workspacePolicy?.privacyEnableFreeMayTrain !== false,
		privacyEnableInputOutputLogging: workspacePolicy?.privacyEnableInputOutputLogging !== false,
		privacyZdrOnly: Boolean(workspacePolicy?.privacyZdrOnly),
		privacyEnableSafetyRetention: workspacePolicy?.privacyEnableSafetyRetention !== false,
		privacyZdrAllowSafetyRetention: workspacePolicy?.privacyZdrAllowSafetyRetention === true,
	};
	const diagnostics: WorkspacePolicyDiagnostics = {
		resolvedModel: args.resolvedModel,
		allowedApiModels: workspacePolicy?.allowedApiModels ?? [],
		blockedApiModels: workspacePolicy?.blockedApiModels ?? [],
		providerAllowlist: workspacePolicy?.providerAllowlist ?? [],
		providerAllowlistConfigured: Boolean(workspacePolicy?.providerAllowlist),
		providerBlocklist: workspacePolicy?.providerBlocklist ?? [],
		requestProviderOnly: hints.only,
		requestProviderIgnore: hints.ignore,
		privacyZdrOnly: effectivePrivacy.privacyZdrOnly,
		privacyEnablePaidMayTrain: effectivePrivacy.privacyEnablePaidMayTrain,
		privacyEnableFreeMayTrain: effectivePrivacy.privacyEnableFreeMayTrain,
		privacyEnableInputOutputLogging: effectivePrivacy.privacyEnableInputOutputLogging,
		privacyEnableSafetyRetention: effectivePrivacy.privacyEnableSafetyRetention,
		privacyZdrAllowSafetyRetention: effectivePrivacy.privacyZdrAllowSafetyRetention,
		droppedByPrivacy: [],
		activeGuardrailIds: workspacePolicy?.activeGuardrailIds ?? [],
		beforeCount: args.providers.length,
		afterCount: args.providers.length,
	};

	let filtered = [...args.providers];
	const filterProviders = (
		predicate: (provider: ProviderCandidate) => boolean,
		reason: string,
	) => {
		const removed = filtered.filter((provider) => !predicate(provider));
		if (removed.length > 0) {
			diagnostics.droppedProviders ??= [];
			diagnostics.droppedProviders.push(...removed.map((provider) => ({
				providerId: provider.providerId,
				apiModelId: provider.apiModelId ?? null,
				providerModelSlug: provider.providerModelSlug ?? null,
				reason,
			})));
		}
		filtered = filtered.filter(predicate);
	};

	if (workspacePolicy?.allowedApiModels) {
		const allowSet = new Set(workspacePolicy.allowedApiModels);
		if (!allowSet.has(args.resolvedModel)) {
			filterProviders(
				(provider) => Boolean(provider.apiModelId && allowSet.has(provider.apiModelId)),
				"model_not_in_allowlist",
			);
			if (!filtered.length) {
				diagnostics.afterCount = 0;
				return {
					ok: false,
					reason: "model_not_allowed",
					diagnostics,
				};
			}
		}
	}

	if (workspacePolicy?.blockedApiModels?.length) {
		const blockSet = new Set(workspacePolicy.blockedApiModels);
		if (blockSet.has(args.resolvedModel)) {
			diagnostics.afterCount = 0;
			return {
				ok: false,
				reason: "model_not_allowed",
				diagnostics,
			};
		}
		filterProviders(
			(provider) => !(provider.apiModelId && blockSet.has(provider.apiModelId)),
			"model_in_blocklist",
		);
	}

	if (workspacePolicy?.providerAllowlist) {
		const allowSet = new Set(workspacePolicy.providerAllowlist);
		filterProviders((provider) => allowSet.has(provider.providerId), "provider_not_in_allowlist");
	}

	if (workspacePolicy?.providerBlocklist?.length) {
		const blockSet = new Set(workspacePolicy.providerBlocklist);
		filterProviders((provider) => !blockSet.has(provider.providerId), "provider_in_blocklist");
	}

	if (hints.only.length) {
		const allowSet = new Set(hints.only);
		filterProviders((provider) => allowSet.has(provider.providerId), "not_in_provider_only");
	}

	if (hints.ignore.length) {
		const blockSet = new Set(hints.ignore);
		filterProviders((provider) => !blockSet.has(provider.providerId), "listed_in_provider_ignore");
	}

	filtered = applyProviderDataPolicySettings({
		providers: filtered,
		settings: effectivePrivacy,
		diagnostics,
	});

	diagnostics.afterCount = filtered.length;
	if (!filtered.length) {
		return {
			ok: false,
			reason: "no_providers",
			diagnostics,
		};
	}

	return {
		ok: true,
		providers: filtered,
		diagnostics,
	};
}

type ProviderDataPolicyTier = "unknown" | "private" | "safety" | "logs" | "trains";
type ProviderDataPolicyConfidence = "unknown" | "confirmed" | "maybe";
type ProviderRouteCostKind = "free" | "paid" | "unknown";

function normalizeDataPolicyTier(value: unknown): ProviderDataPolicyTier {
	const normalized = String(value ?? "").trim().toLowerCase();
	if (normalized === "private" || normalized === "safety" || normalized === "logs" || normalized === "trains") {
		return normalized;
	}
	return "unknown";
}

function normalizeDataPolicyConfidence(value: unknown): ProviderDataPolicyConfidence {
	const normalized = String(value ?? "").trim().toLowerCase();
	if (normalized === "confirmed" || normalized === "maybe") return normalized;
	return "unknown";
}

function normalizePromptTrainingPolicy(value: unknown): string {
	const normalized = String(value ?? "").trim().toLowerCase();
	if (
		normalized === "no_train" ||
		normalized === "may_train" ||
		normalized === "opt_out_available" ||
		normalized === "enterprise_no_train"
	) {
		return normalized;
	}
	return "unknown";
}

function deriveDataPolicyTier(provider: ProviderCandidate): ProviderDataPolicyTier {
	const explicitTier = normalizeDataPolicyTier(provider.dataPolicyTier);
	if (explicitTier !== "unknown") return explicitTier;

	const promptTrainingPolicy = normalizePromptTrainingPolicy(provider.promptTrainingPolicy);
	if (promptTrainingPolicy === "may_train" || promptTrainingPolicy === "opt_out_available") {
		return "trains";
	}
	if (promptTrainingPolicy === "no_train" || promptTrainingPolicy === "enterprise_no_train") {
		return provider.zeroDataRetention === true ? "private" : "logs";
	}
	return "unknown";
}

function priceRuleIsPositive(rule: PriceCard["rules"][number]): boolean {
	const raw = Number(rule.price_per_unit);
	return Number.isFinite(raw) && raw > 0;
}

function routeCostKind(pricingCard: PriceCard | null | undefined): ProviderRouteCostKind {
	if (!pricingCard || !Array.isArray(pricingCard.rules) || pricingCard.rules.length === 0) {
		return "unknown";
	}
	return pricingCard.rules.some(priceRuleIsPositive) ? "paid" : "free";
}

function applyProviderDataPolicySettings(args: {
	providers: ProviderCandidate[];
	settings: {
		privacyEnableInputOutputLogging: boolean;
		privacyEnablePaidMayTrain: boolean;
		privacyEnableFreeMayTrain: boolean;
		privacyZdrOnly: boolean;
		privacyEnableSafetyRetention?: boolean;
		privacyZdrAllowSafetyRetention?: boolean;
	};
	diagnostics: WorkspacePolicyDiagnostics;
}): ProviderCandidate[] {
	const settings = args.settings;

	const allowInputOutputLogging = settings.privacyEnableInputOutputLogging !== false;
	const allowPaidMayTrain = settings.privacyEnablePaidMayTrain !== false;
	const allowFreeMayTrain = settings.privacyEnableFreeMayTrain !== false;
	// Safety retention: kept only for abuse or safety monitoring, for a stated time, never trained on.
	// Turning prompt logging off doesn't drop these; their own setting does. ZDR-only drops them
	// unless the workspace also allows safety retention under ZDR.
	const allowSafetyRetention = settings.privacyEnableSafetyRetention !== false;
	const zdrAllowsSafetyRetention = allowSafetyRetention && settings.privacyZdrAllowSafetyRetention === true;

	if (allowInputOutputLogging && allowPaidMayTrain && allowFreeMayTrain && allowSafetyRetention && !settings.privacyZdrOnly) {
		return args.providers;
	}

	const filtered: ProviderCandidate[] = [];
	for (const provider of args.providers) {
		const tier = deriveDataPolicyTier(provider);
		const confidence = normalizeDataPolicyConfidence(provider.dataPolicyConfidence);
		const costKind = routeCostKind(provider.pricingCard);
		let reason: WorkspacePolicyDiagnostics["droppedByPrivacy"][number]["reason"] | null = null;

		const zdrExceptionForSafety = zdrAllowsSafetyRetention && tier === "safety" && confidence === "confirmed";
		if (settings.privacyZdrOnly && provider.zeroDataRetention !== true && !zdrExceptionForSafety) {
			reason = "zdr_required";
		} else if (tier === "unknown") {
			reason = "data_policy_unknown";
		} else if (confidence !== "confirmed") {
			reason = "data_policy_unverified";
		} else if (!allowInputOutputLogging && tier === "logs") {
			reason = "input_output_logging_disabled";
		} else if (!allowSafetyRetention && tier === "safety") {
			reason = "safety_retention_disabled";
		} else if (tier === "trains") {
			if (costKind === "free" && !allowFreeMayTrain) {
				reason = "free_training_disabled";
			} else if ((costKind === "paid" || costKind === "unknown") && !allowPaidMayTrain) {
				reason = "paid_training_disabled";
			}
		}

		if (reason) {
		args.diagnostics.droppedByPrivacy.push({
			providerId: provider.providerId,
			reason,
			dataPolicyTier: tier,
			dataPolicyConfidence: confidence,
			routeCostKind: costKind,
			capabilityPolicySource: provider.effectiveDataPolicy?.source,
			zdrEligibility: provider.effectiveDataPolicy?.zdrEligibility,
		});
		continue;
		}

		filtered.push(provider);
	}

	return filtered;
}
