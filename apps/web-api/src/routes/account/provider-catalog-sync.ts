import { getDataClient } from "@/data/supabase";
import { PUBLIC_MODEL_CATALOGUE_CACHE_TAGS } from "@/cache/catalogue";
import { purgeWorkerCacheTags } from "@/http/invalidation";
import type { Env } from "@/env";
import { notifyPendingProviderModels } from "@/lib/provider-model-notifications";
import { applyCatalogOverrides, normalizedCatalogDocument, type CatalogOverrides } from "./provider-catalog-overrides";
import {
	fetchAndValidateProviderCatalog,
	normalizeProviderCatalog,
	type ProviderCatalogPreview,
	validateProviderCatalogPricingMeters,
} from "./provider-catalog";
import type { ProviderCatalogRateLimit } from "./provider-catalog-rate-limits";
import { isProviderCatalogBlockedByReview } from "./provider-review-access";
import { applyEmpirioLabsCatalogOverrides, EMPIRIOLABS_MODEL_LIST_URL, fetchEmpirioLabsNativeInference, withEmpirioLabsRoutingSignals } from "./provider-catalog-empiriolabs";

export type ProviderCatalogSyncTrigger = "webhook" | "poll" | "manual";

type ProviderCatalogSource = {
	provider_slug: string;
	catalog_url: string | null;
	management_mode: "remote" | "managed";
	managed_catalog: unknown;
	catalog_overrides?: CatalogOverrides;
	updated_at: string;
	status: string;
	poll_interval_seconds: number;
	consecutive_failures: number;
	webhook_secret_ciphertext: string | null;
	webhook_secret_iv: string | null;
	webhook_secret_hash: string | null;
	etag: string | null;
	last_modified: string | null;
	refresh_requested: boolean;
	created_by: string | null;
	/** SHA-256 of the document the last applied run imported. */
	last_catalog_sha256?: string | null;
};

const SOURCE_SELECT = "provider_slug,catalog_url,management_mode,managed_catalog,catalog_overrides,updated_at,status,poll_interval_seconds,consecutive_failures,webhook_secret_ciphertext,webhook_secret_iv,webhook_secret_hash,etag,last_modified,refresh_requested,created_by,last_catalog_sha256";
const MAX_WEBHOOK_SKEW_SECONDS = 300;

function bytes(value: Uint8Array): ArrayBuffer {
	return Uint8Array.from(value).buffer;
}

function base64(value: Uint8Array): string {
	let binary = "";
	for (const byte of value) binary += String.fromCharCode(byte);
	return btoa(binary);
}

function fromBase64(value: string): Uint8Array {
	const binary = atob(value);
	return Uint8Array.from(binary, (character) => character.charCodeAt(0));
}

function hex(value: Uint8Array): string {
	return Array.from(value, (byte) => byte.toString(16).padStart(2, "0")).join("");
}

async function sha256Text(value: string): Promise<string> {
	return hex(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value))));
}

function fromHex(value: string): Uint8Array | null {
	if (!/^[a-f0-9]{64}$/i.test(value)) return null;
	const output = new Uint8Array(32);
	for (let index = 0; index < output.length; index += 1) output[index] = Number.parseInt(value.slice(index * 2, index * 2 + 2), 16);
	return output;
}

function secretMaterial(env: Env): string {
	const value = env.ASYNC_WEBHOOK_SECRET_ENCRYPTION_KEY?.trim() ?? env.WEBHOOK_SECRET_ENCRYPTION_KEY?.trim() ?? env.KEY_PEPPER_ACTIVE?.trim();
	if (!value) throw new Error("Webhook secret encryption key is missing");
	return value;
}

async function encryptionKey(env: Env, usage: KeyUsage[]): Promise<CryptoKey> {
	const material = new TextEncoder().encode(secretMaterial(env));
	const digest = await crypto.subtle.digest("SHA-256", material);
	return crypto.subtle.importKey("raw", digest, { name: "AES-GCM" }, false, usage);
}

export function generateProviderCatalogWebhookSecret(): string {
	return `whsec_${base64(crypto.getRandomValues(new Uint8Array(32))).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, "")}`;
}

export async function encryptProviderCatalogWebhookSecret(env: Env, secret: string) {
	const iv = crypto.getRandomValues(new Uint8Array(12));
	const ciphertext = await crypto.subtle.encrypt({ name: "AES-GCM", iv: bytes(iv) }, await encryptionKey(env, ["encrypt"]), new TextEncoder().encode(secret));
	const hmacKey = await crypto.subtle.importKey("raw", new TextEncoder().encode(secretMaterial(env)), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
	const hash = await crypto.subtle.sign("HMAC", hmacKey, new TextEncoder().encode(secret));
	return { webhook_secret_ciphertext: base64(new Uint8Array(ciphertext)), webhook_secret_iv: base64(iv), webhook_secret_hash: hex(new Uint8Array(hash)) };
}

export async function decryptProviderCatalogWebhookSecret(env: Env, source: Pick<ProviderCatalogSource, "webhook_secret_ciphertext" | "webhook_secret_iv">): Promise<string> {
	if (!source.webhook_secret_ciphertext || !source.webhook_secret_iv) throw new Error("Provider webhook secret is not configured");
	const plaintext = await crypto.subtle.decrypt({ name: "AES-GCM", iv: bytes(fromBase64(source.webhook_secret_iv)) }, await encryptionKey(env, ["decrypt"]), bytes(fromBase64(source.webhook_secret_ciphertext)));
	return new TextDecoder().decode(plaintext);
}

export async function signProviderCatalogWebhook(secret: string, timestamp: string, body: string): Promise<string> {
	const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
	return hex(new Uint8Array(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(`${timestamp}.${body}`))));
}

export async function verifyProviderCatalogWebhookSignature(args: { secret: string; timestamp: string | null; signature: string | null; body: string; nowSeconds?: number }): Promise<boolean> {
	if (!args.timestamp || !args.signature) return false;
	const timestampSeconds = Number(args.timestamp);
	if (!Number.isInteger(timestampSeconds) || Math.abs((args.nowSeconds ?? Math.floor(Date.now() / 1000)) - timestampSeconds) > MAX_WEBHOOK_SKEW_SECONDS) return false;
	const expected = fromHex(args.signature.startsWith("v1=") ? args.signature.slice(3) : args.signature);
	if (!expected) return false;
	const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(args.secret), { name: "HMAC", hash: "SHA-256" }, false, ["verify"]);
	return crypto.subtle.verify("HMAC", key, bytes(expected), new TextEncoder().encode(`${args.timestamp}.${args.body}`));
}

function nextPollAt(intervalSeconds: number, failures: number): string {
	const backoff = Math.min(86_400, intervalSeconds * 2 ** Math.min(failures, 6));
	return new Date(Date.now() + backoff * 1000).toISOString();
}

function publicPreview(preview: ProviderCatalogPreview) {
	return { valid: preview.valid, modelCount: preview.modelCount, truncated: preview.truncated, issues: preview.issues, warnings: preview.warnings ?? [], models: preview.models };
}

/**
 * Replaces the provider's limits with those its feed declares. Limits skip catalog review and
 * releases but wait for the provider application to be approved; approval forces a fresh sync.
 */
async function applyDeclaredRateLimits(client: any, source: ProviderCatalogSource, limits: ProviderCatalogRateLimit[]): Promise<void> {
	const link = await client.from("provider_account_links").select("status,linked_by").eq("provider_slug", source.provider_slug).in("status", ["pending", "active"]).order("status", { ascending: true }).limit(1).maybeSingle();
	if (link.error) throw link.error;
	if (await isProviderCatalogBlockedByReview(client, source.provider_slug, { status: link.data?.status ?? "pending", linkedBy: link.data?.linked_by ?? source.created_by })) return;
	const saved = await client.rpc("save_provider_rate_limits", { p_provider_slug: source.provider_slug, p_actor_id: null, p_actor_kind: "provider", p_expected_version: null, p_limits: limits, p_check_version: false });
	if (saved.error) {
		console.error("provider_rate_limits_apply_failed", { providerSlug: source.provider_slug, errorCode: saved.error.code });
		throw new Error("The declared rate limits could not be applied. Existing limits remain unchanged.");
	}
}

async function notifyProviderOwners(client: any, providerSlug: string, runId: string, title: string, message: string) {
	const links = await client.from("provider_account_links").select("workspace_id").eq("provider_slug", providerSlug).in("status", ["pending", "active"]);
	if (links.error || !links.data?.length) return;
	await client.from("provider_catalog_events").insert(links.data.map((row: any) => ({ provider_slug: providerSlug, run_id: runId, workspace_id: row.workspace_id, event_type: "catalog_needs_changes", title, message })));
}

export async function syncProviderCatalog(env: Env, providerSlug: string, trigger: ProviderCatalogSyncTrigger, externalEventId?: string, executionCtx: object = {}): Promise<{ status: string; runId?: string; modelCount?: number }> {
	const client = getDataClient(env);
	const sourceResult = await client.from("provider_catalog_sources").select(SOURCE_SELECT).eq("provider_slug", providerSlug).maybeSingle();
	if (sourceResult.error) throw sourceResult.error;
	let source = sourceResult.data as ProviderCatalogSource | null;
	if (!source) throw new Error("Provider catalog source not found");
	if (source.status !== "active") return { status: "paused" };
	const leaseToken = crypto.randomUUID();
	const lease = await client.rpc("claim_provider_catalog_sync", { p_provider_slug: providerSlug, p_lease_token: leaseToken, p_lease_seconds: 300 });
	if (lease.error) throw lease.error;
	if (lease.data !== true) {
		await client.from("provider_catalog_sources").update({ refresh_requested: true, next_poll_at: new Date().toISOString(), updated_at: new Date().toISOString() }).eq("provider_slug", providerSlug);
		return { status: "busy" };
	}
	let lastLeaseRenewal = Date.now();
	const renewLease = async (force = false) => {
		if (!force && Date.now() - lastLeaseRenewal < 60_000) return;
		const renewed = await client.rpc("renew_provider_catalog_sync", { p_provider_slug: providerSlug, p_lease_token: leaseToken, p_lease_seconds: 300 });
		if (renewed.error) throw renewed.error;
		if (renewed.data !== true) throw new Error("provider_catalog_sync_lease_lost");
		lastLeaseRenewal = Date.now();
	};

	try {
	const runResult = await client.from("provider_catalog_sync_runs").insert({
		provider_slug: providerSlug,
		trigger,
		external_event_id: externalEventId ?? null,
		status: "processing",
		catalog_url: source.catalog_url,
	}).select("id").single();
	let runId: string;
	if (runResult.error) {
		if (!externalEventId || runResult.error.code !== "23505") throw runResult.error;
		const existing = await client.from("provider_catalog_sync_runs").select("id,status,created_at")
			.eq("provider_slug", providerSlug).eq("external_event_id", externalEventId).maybeSingle();
		if (existing.error) throw existing.error;
		if (!existing.data || !["failed", "processing"].includes(existing.data.status)) return { status: "duplicate" };
		const newer = await client.from("provider_catalog_sync_runs").select("id")
			.eq("provider_slug", providerSlug).eq("status", "applied")
			.gt("created_at", existing.data.created_at).limit(1).maybeSingle();
		if (newer.error) throw newer.error;
		if (newer.data) return { status: "duplicate" };
		// The provider lease is already held, so another active sync cannot be
		// reclaimed here. Recover interrupted receipts; completed deliveries stay deduplicated.
		const resumed = await client.from("provider_catalog_sync_runs").update({
			status: "processing", review_status: "pending", started_at: new Date().toISOString(),
			completed_at: null, error_message: null,
		}).eq("id", existing.data.id).eq("status", existing.data.status).select("id").maybeSingle();
		if (resumed.error) throw resumed.error;
		if (!resumed.data) return { status: "duplicate" };
		runId = String(resumed.data.id);
	} else runId = String(runResult.data.id);

	try {
		// Consume before reading the document, under the sync lease. Edits arriving
		// after this point retain their refresh flag for the next pass.
		const started = await client.rpc("consume_provider_catalog_refresh", { p_provider_slug: providerSlug });
		if (started.error) throw started.error;
		const fresh = await client.from("provider_catalog_sources").select(SOURCE_SELECT).eq("provider_slug", providerSlug).single();
		if (fresh.error) throw fresh.error;
		source = fresh.data as ProviderCatalogSource;
		const catalog = source.management_mode === "managed"
			? {
				preview: normalizeProviderCatalog(source.managed_catalog ?? {}),
				sha256: await sha256Text(JSON.stringify(source.managed_catalog ?? {})),
				etag: null,
				lastModified: null,
				notModified: false as const,
			}
			: await fetchAndValidateProviderCatalog(source.catalog_url ?? "", fetch, trigger === "poll" && started.data !== true ? { etag: source.etag, lastModified: source.last_modified } : undefined);
		const finishNotModified = async (reason?: string) => {
			// The feed is unchanged, but EmpirioLabs' native_inference list may not be. Apply it to the
			// existing routes; the RPC writes only routes whose rank or override changes. A failed list read
			// sends nothing, so ranks stay and the next poll retries. An edit queued meanwhile wins: the RPC
			// skips while refresh_requested is set, and the queued full sync applies fresh signals.
			if (source.management_mode === "remote" && providerSlug === "empiriolabs") {
				const flags = await fetchEmpirioLabsNativeInference();
				if (flags) {
					await renewLease(true);
					const signals = await client.rpc("apply_provider_catalog_routing_signals", { p_provider_slug: providerSlug, p_routing_signals: { source: EMPIRIOLABS_MODEL_LIST_URL, nativeInference: Object.fromEntries(flags) } });
					if (signals.error) console.error("provider_catalog_routing_signals_failed", { providerSlug, errorCode: signals.error.code });
					else if (Number(signals.data) > 0) {
						try { await purgeWorkerCacheTags(executionCtx, [...PUBLIC_MODEL_CATALOGUE_CACHE_TAGS, "web-api-model-pricing", "web-api-model-details", "web-api-compare"]); }
						catch { console.error("provider_catalog_cache_purge_failed", { providerSlug }); }
					}
				}
			}
			const now = new Date().toISOString();
			await client.from("provider_catalog_sync_runs").update({ status: "not_modified", completed_at: now, ...(reason ? { validation_summary: { reason } } : {}) }).eq("id", runId);
			await client.from("provider_catalog_sources").update({ last_polled_at: now, last_success_at: now, consecutive_failures: 0, last_error: null, etag: catalog.etag, last_modified: catalog.lastModified, updated_at: now }).eq("provider_slug", providerSlug);
			// A review or edit arriving during the fetch keeps its refresh flag and due time.
			await client.from("provider_catalog_sources").update({ next_poll_at: nextPollAt(source.poll_interval_seconds, 0) }).eq("provider_slug", providerSlug).eq("refresh_requested", false);
			return { status: "not_modified" as const, runId };
		};
		// Awaited so the run and source writes finish before the finally block releases the lease.
		if (!("preview" in catalog)) return await finishNotModified();
		// A scheduled poll that fetched the same document as the last applied run, with no review or
		// edit pending, is a 304 without the header: feeds without ETags (EmpirioLabs) re-applied an
		// unchanged catalogue every 6 hours, rewriting ~300 live routing rows and resetting every
		// catalogue-keyed cache (and the gateway's full catalogue reload) each time.
		if (source.management_mode === "remote" && trigger === "poll" && started.data !== true
			&& source.last_catalog_sha256 && catalog.sha256 === source.last_catalog_sha256) {
			return await finishNotModified("catalog_unchanged");
		}
		await renewLease(true);
		const feedModels = catalog.preview.allModels;
		const effectivePreview = source.management_mode === "remote" && catalog.preview.valid
			? normalizeProviderCatalog(normalizedCatalogDocument(providerSlug === "empiriolabs"
				? applyEmpirioLabsCatalogOverrides(feedModels, source.catalog_overrides ?? {})
				: applyCatalogOverrides(feedModels, source.catalog_overrides ?? {})))
			: catalog.preview;
		const preview = await validateProviderCatalogPricingMeters(client, effectivePreview);
		if (!preview.valid) {
			await renewLease(true);
			await client.from("provider_catalog_sync_runs").update({ status: "rejected", review_status: "needs_changes", model_count: preview.modelCount, model_preview: publicPreview(preview), validation_summary: { valid: false, issues: preview.issues }, completed_at: new Date().toISOString(), error_message: "Catalog validation failed." }).eq("id", runId);
			await client.from("provider_catalog_sources").update({ last_error: "Catalog validation failed.", consecutive_failures: source.consecutive_failures + 1, next_poll_at: nextPollAt(source.poll_interval_seconds, source.consecutive_failures + 1), updated_at: new Date().toISOString() }).eq("provider_slug", providerSlug);
			await notifyProviderOwners(client, providerSlug, runId, "Catalog needs changes", preview.issues[0]?.message ?? "Catalog validation failed.");
			return { status: "rejected", runId, modelCount: preview.modelCount };
		}

		// EmpirioLabs resells many models it does not host. Its plain model list says which, and
		// promotion ranks those offers last resort. A failed list read sends no signal, so
		// existing ranks stay. Fetch before the heartbeat below, which fixes the expected version.
		const remoteModels = source.management_mode === "remote" && providerSlug === "empiriolabs"
			? withEmpirioLabsRoutingSignals(preview.allModels, await fetchEmpirioLabsNativeInference())
			: preview.allModels;

		// Lease renewals also advance updated_at. Re-read after the heartbeat, but
		// never accept a document/configuration edit made while this feed was fetched.
		await renewLease(true);
		const current = await client.from("provider_catalog_sources").select(SOURCE_SELECT).eq("provider_slug", providerSlug).single();
		if (current.error) throw current.error;
		const currentSource = current.data as ProviderCatalogSource;
		const unchanged = (["catalog_url", "management_mode", "managed_catalog", "catalog_overrides", "status"] as const)
			.every((field) => JSON.stringify(source[field] ?? null) === JSON.stringify(currentSource[field] ?? null));
		const applied = !unchanged
			? { data: null, error: { message: "provider_catalog_version_conflict", code: "40001", details: "", hint: "" } }
			: source.management_mode === "remote"
			? await client.rpc("apply_provider_catalog_feed_snapshot", { p_provider_slug: providerSlug, p_run_id: runId, p_feed_models: feedModels, p_models: remoteModels, p_expected_version: currentSource.updated_at })
			: await client.rpc("apply_provider_catalog_snapshot", { p_provider_slug: providerSlug, p_run_id: runId, p_models: preview.allModels });
		if (applied.error) {
			if (applied.error.message.includes("provider_catalog_version_conflict")) {
				// An edit won the race. Preserve it and retry promptly without sending
				// a misleading failure notification for normal concurrent activity.
				await client.from("provider_catalog_sync_runs").update({ status: "not_modified", completed_at: new Date().toISOString(), validation_summary: { reason: "catalog_changed_during_import" } }).eq("id", runId);
				await client.from("provider_catalog_sources").update({ refresh_requested: true, next_poll_at: new Date(Date.now() + 60_000).toISOString() }).eq("provider_slug", providerSlug);
				return { status: "not_modified", runId };
			}
			console.error("provider_catalog_apply_failed", { providerSlug, errorCode: applied.error.code });
			if (applied.error.message.includes("provider_catalog_model_unavailable")) throw new Error("A catalog model ID refers to a hidden or unavailable model. Use a public canonical model ID.");
			if (applied.error.message.includes("provider_catalog_namespace_not_owned")) throw new Error("Unknown model ID outside your provider namespace. Use an existing canonical model ID or your own provider namespace.");
			if (applied.error.message.includes("provider_catalog_conditional_pricing_not_supported")) throw new Error("Conditional prices are not supported by V1 billing. Provide an effective unconditional price.");
			throw new Error("The catalog could not be applied. Existing offers and prices remain unchanged.");
		}
		// Limits follow only an applied snapshot, so a rejected or conflicting one changes nothing.
		// A failed save leaves the snapshot applied and requests a prompt full refetch to retry.
		// A feed without rate_limits leaves limits managed in provider settings untouched.
		let rateLimitsError: string | null = null;
		if (catalog.preview.rateLimits) {
			try { await applyDeclaredRateLimits(client, source, catalog.preview.rateLimits); }
			catch (error) { rateLimitsError = error instanceof Error ? error.message : "The declared rate limits could not be applied."; }
		}
		await renewLease(true);
		const now = new Date().toISOString();
		await client.from("provider_catalog_sync_runs").update({ status: "applied", catalog_sha256: catalog.sha256, model_count: preview.modelCount, model_preview: publicPreview(preview), validation_summary: { valid: true, issues: [], warnings: preview.warnings ?? [], checked_at: now }, completed_at: now }).eq("id", runId);
		await client.from("provider_catalog_sources").update({ last_success_at: now, last_polled_at: trigger === "poll" ? now : undefined, last_catalog_sha256: catalog.sha256, etag: catalog.etag, last_modified: catalog.lastModified, consecutive_failures: 0, last_error: rateLimitsError, ...(rateLimitsError ? { refresh_requested: true, next_poll_at: new Date(Date.now() + 5 * 60_000).toISOString() } : {}), updated_at: now }).eq("provider_slug", providerSlug);
		await client.from("provider_catalog_sources").update({ next_poll_at: nextPollAt(source.poll_interval_seconds, 0) }).eq("provider_slug", providerSlug).eq("refresh_requested", false);
		// Include legacy snapshots: dropping v1.2 policy is itself a withdrawal.
		// Persistence already succeeded; a purge failure must not report a failed import.
		try {
			await purgeWorkerCacheTags(executionCtx, [...PUBLIC_MODEL_CATALOGUE_CACHE_TAGS, "web-api-model-pricing", "web-api-model-details", "web-api-compare"]);
		} catch { console.error("provider_catalog_cache_purge_failed", { providerSlug }); }
		await notifyPendingProviderModels(env).catch(() => { console.error("provider_model_notification_failed"); });
		return { status: "applied", runId, modelCount: Number(applied.data ?? preview.modelCount) };
	} catch (error) {
		const message = error instanceof Error ? error.message : "Provider catalog sync failed.";
		await renewLease(true);
		await client.from("provider_catalog_sync_runs").update({ status: "failed", review_status: "needs_changes", error_message: message.slice(0, 500), completed_at: new Date().toISOString() }).eq("id", runId);
		await client.from("provider_catalog_sources").update({ refresh_requested: true, last_error: message.slice(0, 500), consecutive_failures: source.consecutive_failures + 1, next_poll_at: nextPollAt(source.poll_interval_seconds, source.consecutive_failures + 1), updated_at: new Date().toISOString() }).eq("provider_slug", providerSlug);
		await notifyProviderOwners(client, providerSlug, runId, "Catalog sync failed", message.slice(0, 500));
		throw error;
	}
	} finally {
		await client.rpc("release_provider_catalog_sync", { p_provider_slug: providerSlug, p_lease_token: leaseToken });
	}
}

export async function runProviderCatalogPollingJob(env: Env, limit = 20, executionCtx: object = {}): Promise<{ attempted: number; applied: number; failed: number }> {
	const client = getDataClient(env);
	const now = new Date().toISOString();
	const sources = await client.from("provider_catalog_sources").select("provider_slug").eq("status", "active").or(`next_poll_at.lte.${now},and(refresh_requested.eq.true,next_poll_at.is.null)`).order("next_poll_at", { ascending: true, nullsFirst: true }).limit(limit);
	if (sources.error) throw sources.error;
	let applied = 0;
	let failed = 0;
	for (const source of sources.data ?? []) {
		try {
			const result = await syncProviderCatalog(env, String(source.provider_slug), "poll", undefined, executionCtx);
			if (result.status === "applied") applied += 1;
		} catch {
			failed += 1;
		}
	}
	return { attempted: sources.data?.length ?? 0, applied, failed };
}

export async function activateDueProviderCatalogReleases(env: Env): Promise<number> {
	const result = await getDataClient(env).rpc("activate_due_provider_catalog_releases");
	if (result.error) throw result.error;
	return Number(result.data ?? 0);
}
