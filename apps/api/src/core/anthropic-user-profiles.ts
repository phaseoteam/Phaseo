// Anthropic user profiles
// Purpose: Tell Anthropic which Phaseo workspace each Claude API request is for.
// Why: Requests the gateway sends with its own Anthropic key all arrive under one Anthropic
//   organization. With a user profile (uprof_) per workspace on each request, an Anthropic
//   restriction or ban applies to that workspace instead of to every Phaseo customer.
//   https://platform.claude.com/docs/en/manage-claude/user-profiles
// How: Once the model is known the request pipeline starts reading the workspace's profile ID
//   from a tiered cache, and the executor joins that read and sends the ID as
//   `anthropic-user-profile-id`. A workspace without one is served unattributed while a
//   background task creates its profile. A scheduled sync copies Anthropic's enforcement
//   status onto the stored rows, because Anthropic sends no webhooks for it.
// Off unless ANTHROPIC_USER_PROFILES_ENABLED is "true". It is deliberately not in the wrangler
//   configs: phaseo-gateway is at Cloudflare's 200 text-binding limit, so free a binding before
//   setting it there.

import { dispatchBackground, getBindingsIfConfigured, getSupabaseAdmin } from "@/runtime/env";
import { tieredRead, writeTiered } from "@core/tiered-cache";

/** The Messages, Message Batches and token counting header that attributes a request. */
export const ANTHROPIC_USER_PROFILE_HEADER = "anthropic-user-profile-id";

// The user profile endpoints are documented on this version only. Messages calls keep 2023-06-01.
const USER_PROFILES_API_VERSION = "2026-10-21";
const CACHE_KEY_PREFIX = "gateway:anthropic-user-profile:v1:";
const CACHE_L1_FRESH_MS = 60_000;
const CACHE_L3 = { freshS: 300, expirationS: 7 * 86_400 } as const;
// After a provisioning attempt this isolate waits this long before asking again.
const PROVISION_RETRY_MS = 5 * 60_000;
const PROVISION_TIMEOUT_MS = 10_000;
const ENFORCEMENT_PAGE_LIMIT = 100;
const ENFORCEMENT_MAX_PAGES = 200;
const PROFILE_ID_PATTERN = /^uprof_[A-Za-z0-9]{1,128}$/;
// Statuses the sync lists. `unrestricted` is the default and is never listed.
const ENFORCED_STATUSES = ["pending", "restricted", "banned"] as const;
// Routes served by the Claude API with the gateway's ANTHROPIC_API_KEY (anthropic-us only adds
// inference_geo), so their profiles live in the same organization.
const CLAUDE_API_PROVIDER_IDS = new Set(["anthropic", "anthropic-us"]);

export type AnthropicUserProfileRef = {
	profileId: string | null;
	enforcementStatus: string;
};

export type AnthropicEnforcementAction = {
	type: string;
	id: string;
	reason: string;
	action: string | null;
	opened_at: string;
	expires_at: string | null;
};

type AnthropicUserProfile = {
	id: string;
	enforcement_status: string;
	enforcement_actions: AnthropicEnforcementAction[];
};

const provisionAttemptedAt = new Map<string, number>();

export function __resetAnthropicUserProfilesForTests(): void {
	provisionAttemptedAt.clear();
}

function bindings(): Record<string, string | undefined> {
	return (getBindingsIfConfigured() ?? {}) as unknown as Record<string, string | undefined>;
}

export function anthropicUserProfilesEnabled(): boolean {
	const env = bindings();
	return env.ANTHROPIC_USER_PROFILES_ENABLED === "true" && Boolean(env.ANTHROPIC_API_KEY?.trim());
}

function anthropicApiBase(): string {
	return String(bindings().ANTHROPIC_BASE_URL || "https://api.anthropic.com").replace(/\/+$/, "");
}

function managementHeaders(): Record<string, string> {
	return {
		"content-type": "application/json",
		"anthropic-version": USER_PROFILES_API_VERSION,
		"x-api-key": String(bindings().ANTHROPIC_API_KEY ?? "").trim(),
	};
}

export function anthropicUserProfileCacheKey(workspaceId: string): string {
	return `${CACHE_KEY_PREFIX}${workspaceId}`;
}

function isProfileRef(value: unknown): value is AnthropicUserProfileRef {
	if (!value || typeof value !== "object") return false;
	const record = value as Record<string, unknown>;
	return (record.profileId === null || (typeof record.profileId === "string" && PROFILE_ID_PATTERN.test(record.profileId))) &&
		typeof record.enforcementStatus === "string";
}

async function loadProfileRef(workspaceId: string): Promise<AnthropicUserProfileRef> {
	const { data, error } = await getSupabaseAdmin()
		.from("workspace_anthropic_user_profiles")
		.select("profile_id,status,enforcement_status")
		.eq("workspace_id", workspaceId)
		.maybeSingle();
	if (error) throw new Error(`anthropic_user_profile_lookup_failed:${error.message}`);
	const row = data as { profile_id?: string | null; status?: string | null; enforcement_status?: string | null } | null;
	const profileId = row?.status === "active" && typeof row.profile_id === "string" && PROFILE_ID_PATTERN.test(row.profile_id)
		? row.profile_id
		: null;
	return { profileId, enforcementStatus: String(row?.enforcement_status ?? "unrestricted") };
}

async function cacheProfileRef(workspaceId: string, ref: AnthropicUserProfileRef): Promise<void> {
	await writeTiered({ key: anthropicUserProfileCacheKey(workspaceId), l2: false, l3: CACHE_L3 }, ref);
}

/**
 * The workspace's user profile as last stored, from cache. When it has none yet and the feature
 * is on, a background task is started to create it; this request still goes out unattributed.
 */
export async function resolveAnthropicUserProfile(workspaceId: string): Promise<AnthropicUserProfileRef | null> {
	if (!workspaceId || !anthropicUserProfilesEnabled()) return null;
	const ref = await readProfileRef(workspaceId);
	if (!ref?.profileId) scheduleProvisioning(workspaceId);
	return ref;
}

function readProfileRef(workspaceId: string): Promise<AnthropicUserProfileRef | null> {
	// Concurrent reads of one key share a single load, so the executor's read joins a prefetch.
	return tieredRead<AnthropicUserProfileRef>({
		key: anthropicUserProfileCacheKey(workspaceId),
		loader: () => loadProfileRef(workspaceId),
		l1FreshMs: CACHE_L1_FRESH_MS,
		l2: false,
		l3: CACHE_L3,
		validate: isProfileRef,
	});
}

/**
 * Starts reading the workspace's profile as soon as the requested model is known, so a cold
 * isolate's KV or database read overlaps routing instead of delaying the call to Anthropic.
 * Only for Anthropic's own Claude models: other requests never need it. Never creates a profile and never throws;
 * the executor decides whether the request is attributed.
 */
export function prefetchAnthropicUserProfile(input: { workspaceId: string | null | undefined; model: string | null | undefined }): void {
	if (!input.workspaceId || !isAnthropicClaudeModel(input.model) || !anthropicUserProfilesEnabled()) return;
	readProfileRef(input.workspaceId).catch(() => undefined);
}

// "anthropic/<model>" (provider prefix already removed), or a bare Anthropic ID such as
// "claude-opus-5-5". Another publisher's model with "claude" in its name has its own prefix.
const ANTHROPIC_CLAUDE_MODEL_PATTERN = /^(?:anthropic\/|claude-[^/]*$)/i;

/** Whether the requested model is one of Anthropic's own Claude models. */
export function isAnthropicClaudeModel(model: string | null | undefined): boolean {
	return typeof model === "string" && ANTHROPIC_CLAUDE_MODEL_PATTERN.test(model.trim());
}

/** Whether a request's profile is looked up: the flag is on and it is a gateway-key Claude API request. */
export function anthropicUserProfileApplies(input: { providerId: string; keySource: string | undefined }): boolean {
	return CLAUDE_API_PROVIDER_IDS.has(input.providerId) && input.keySource === "gateway" && anthropicUserProfilesEnabled();
}

/**
 * The header for a Claude API request. Only requests the gateway pays for with its own key on the
 * Claude API are attributed: BYOK traffic is already under the customer's own organization, and
 * Claude Platform on AWS and Microsoft Foundry keep their user profiles in other organizations.
 * A failed lookup never fails the request; it goes out unattributed.
 */
export async function anthropicUserProfileHeaders(input: {
	providerId: string;
	keySource: string | undefined;
	workspaceId: string;
}): Promise<Record<string, string>> {
	if (!anthropicUserProfileApplies(input)) return {};
	try {
		const ref = await resolveAnthropicUserProfile(input.workspaceId);
		return ref?.profileId ? { [ANTHROPIC_USER_PROFILE_HEADER]: ref.profileId } : {};
	} catch (error) {
		console.error("anthropic_user_profile_lookup_failed", {
			workspace_id: input.workspaceId,
			error: error instanceof Error ? error.message : String(error),
		});
		return {};
	}
}

function scheduleProvisioning(workspaceId: string): void {
	const now = Date.now();
	const last = provisionAttemptedAt.get(workspaceId);
	if (last !== undefined && now - last < PROVISION_RETRY_MS) return;
	provisionAttemptedAt.set(workspaceId, now);
	dispatchBackground(provisionAnthropicUserProfile(workspaceId));
}

function parseProfile(value: unknown): AnthropicUserProfile {
	const record = (value && typeof value === "object" ? value : {}) as Record<string, unknown>;
	const id = typeof record.id === "string" ? record.id : "";
	if (!PROFILE_ID_PATTERN.test(id)) throw new Error("anthropic_user_profile_invalid_id");
	return {
		id,
		// Anthropic may add statuses; an unknown one is kept as sent and treated as restricted.
		enforcement_status: typeof record.enforcement_status === "string" ? record.enforcement_status : "unrestricted",
		enforcement_actions: Array.isArray(record.enforcement_actions)
			? (record.enforcement_actions as AnthropicEnforcementAction[])
			: [],
	};
}

/**
 * Creates the workspace's user profile if no other instance is doing so, and stores it.
 * POST /v1/user_profiles is not idempotent, so the claim function decides who may call it.
 * Returns the stored profile ID, or null when another instance holds the claim.
 */
export async function provisionAnthropicUserProfile(workspaceId: string): Promise<string | null> {
	const supabase = getSupabaseAdmin();
	const claim = await supabase.rpc("claim_anthropic_user_profile_provisioning", { p_workspace_id: workspaceId });
	if (claim.error) throw new Error(`anthropic_user_profile_claim_failed:${claim.error.message}`);
	if (claim.data !== true) return null;

	let profile: AnthropicUserProfile;
	try {
		const res = await fetch(`${anthropicApiBase()}/v1/user_profiles`, {
			method: "POST",
			headers: managementHeaders(),
			// Only what Anthropic needs to attribute the traffic: a Phaseo workspace is a customer
			// buying API access (passthrough), identified by its workspace ID.
			body: JSON.stringify({
				access_type: "passthrough",
				external_user_details: { reference_id: workspaceId },
			}),
			signal: AbortSignal.timeout(PROVISION_TIMEOUT_MS),
		});
		if (!res.ok) {
			const detail = (await res.text().catch(() => "")).slice(0, 300);
			throw new Error(`anthropic_user_profile_create_failed:${res.status}:${detail}`);
		}
		profile = parseProfile(await res.json());
	} catch (error) {
		const message = error instanceof Error ? error.message : String(error);
		await supabase
			.from("workspace_anthropic_user_profiles")
			.update({ status: "failed", last_error: message.slice(0, 500) })
			.eq("workspace_id", workspaceId)
			.is("profile_id", null);
		throw error;
	}

	const stored = await supabase
		.from("workspace_anthropic_user_profiles")
		.update({
			profile_id: profile.id,
			status: "active",
			last_error: null,
			enforcement_status: profile.enforcement_status,
			enforcement_actions: profile.enforcement_actions,
			enforcement_checked_at: new Date().toISOString(),
		})
		.eq("workspace_id", workspaceId)
		.is("profile_id", null);
	if (stored.error) {
		// The profile exists at Anthropic but is not stored; the stale claim is retried later and
		// creates another. Log the orphan so it can be cleaned up.
		console.error("anthropic_user_profile_store_failed", {
			workspace_id: workspaceId,
			profile_id: profile.id,
			error: stored.error.message,
		});
		throw new Error(`anthropic_user_profile_store_failed:${stored.error.message}`);
	}
	await cacheProfileRef(workspaceId, { profileId: profile.id, enforcementStatus: profile.enforcement_status });
	console.log("anthropic_user_profile_created", { workspace_id: workspaceId, profile_id: profile.id });
	return profile.id;
}

async function listEnforcedProfiles(): Promise<Map<string, AnthropicUserProfile>> {
	const enforced = new Map<string, AnthropicUserProfile>();
	let page: string | null = null;
	for (let i = 0; i < ENFORCEMENT_MAX_PAGES; i++) {
		const params = new URLSearchParams({ limit: String(ENFORCEMENT_PAGE_LIMIT) });
		for (const status of ENFORCED_STATUSES) params.append("enforcement_status[]", status);
		if (page) params.set("page", page);
		const res = await fetch(`${anthropicApiBase()}/v1/user_profiles?${params.toString()}`, {
			headers: managementHeaders(),
			signal: AbortSignal.timeout(PROVISION_TIMEOUT_MS),
		});
		if (!res.ok) {
			const detail = (await res.text().catch(() => "")).slice(0, 300);
			throw new Error(`anthropic_user_profile_list_failed:${res.status}:${detail}`);
		}
		const body = (await res.json()) as { data?: unknown[]; next_page?: string | null };
		for (const item of body.data ?? []) {
			const profile = parseProfile(item);
			enforced.set(profile.id, profile);
		}
		// A filtered page can be short or empty and still have more; only a null cursor ends it.
		page = typeof body.next_page === "string" && body.next_page ? body.next_page : null;
		if (!page) return enforced;
	}
	throw new Error("anthropic_user_profile_list_too_many_pages");
}

export type AnthropicEnforcementSyncSummary = {
	enforced: number;
	updated: number;
	cleared: number;
	unknownProfiles: number;
};

/**
 * Copies Anthropic's open enforcement actions onto the stored profiles: every profile Anthropic
 * lists as pending, restricted or banned is updated, and every stored profile that was enforced
 * but is no longer listed goes back to unrestricted.
 */
export async function syncAnthropicUserProfileEnforcement(): Promise<AnthropicEnforcementSyncSummary> {
	const summary: AnthropicEnforcementSyncSummary = { enforced: 0, updated: 0, cleared: 0, unknownProfiles: 0 };
	if (!anthropicUserProfilesEnabled()) return summary;
	const supabase = getSupabaseAdmin();
	const enforced = await listEnforcedProfiles();
	summary.enforced = enforced.size;
	const checkedAt = new Date().toISOString();

	const previous = await supabase
		.from("workspace_anthropic_user_profiles")
		.select("workspace_id,profile_id,enforcement_status")
		.neq("enforcement_status", "unrestricted");
	if (previous.error) throw new Error(`anthropic_user_profile_enforced_lookup_failed:${previous.error.message}`);

	for (const profile of enforced.values()) {
		const result = await supabase
			.from("workspace_anthropic_user_profiles")
			.update({
				enforcement_status: profile.enforcement_status,
				enforcement_actions: profile.enforcement_actions,
				enforcement_checked_at: checkedAt,
			})
			.eq("profile_id", profile.id)
			.select("workspace_id");
		if (result.error) throw new Error(`anthropic_user_profile_enforcement_update_failed:${result.error.message}`);
		const workspaceId = (result.data as { workspace_id: string }[] | null)?.[0]?.workspace_id;
		if (!workspaceId) {
			// A profile from before a workspace was deleted, or an orphan from a failed store.
			summary.unknownProfiles++;
			continue;
		}
		summary.updated++;
		await cacheProfileRef(workspaceId, { profileId: profile.id, enforcementStatus: profile.enforcement_status });
		console.warn("anthropic_user_profile_enforced", {
			workspace_id: workspaceId,
			profile_id: profile.id,
			enforcement_status: profile.enforcement_status,
			actions: profile.enforcement_actions.map((action) => ({ type: action.type, reason: action.reason, id: action.id })),
		});
	}

	for (const row of (previous.data ?? []) as { workspace_id: string; profile_id: string | null }[]) {
		if (row.profile_id && enforced.has(row.profile_id)) continue;
		const cleared = await supabase
			.from("workspace_anthropic_user_profiles")
			.update({ enforcement_status: "unrestricted", enforcement_actions: [], enforcement_checked_at: checkedAt })
			.eq("workspace_id", row.workspace_id);
		if (cleared.error) throw new Error(`anthropic_user_profile_enforcement_clear_failed:${cleared.error.message}`);
		summary.cleared++;
		await cacheProfileRef(row.workspace_id, { profileId: row.profile_id, enforcementStatus: "unrestricted" });
	}
	return summary;
}
