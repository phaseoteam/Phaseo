// Track public catalog state and claim announcements; embed formatting lives in public-model-announcement-discord.ts.
import { getSupabaseAdmin } from "@/runtime/env";
import { readBindingEnv, toBool } from "./helpers";
import { buildPublicModelAnnouncementPayload } from "./public-model-announcement-discord";
import { sendDiscordWebhookPayload } from "./discord-webhook";
import { deliverPrivateModelDiscoveryMessage } from "./private-model-discovery-notifications";

const PUBLIC_ANNOUNCEMENT_BATCH_SIZE = 10;
const PUBLIC_ANNOUNCEMENT_STATE_BATCH_SIZE = 100;
const PUBLIC_ANNOUNCEMENT_PAGE_SIZE = 1_000;
const PUBLIC_ANNOUNCEMENT_CLAIM_LEASE_SECONDS = 300;
const PUBLIC_MODEL_DISCOVERY_USERNAME = "Phaseo Public Model Discovery";
const PUBLIC_MODEL_DISCOVERY_AVATAR_URL = "https://phaseo.app/png_logo_light.png";
const PUBLIC_MODELS_URL = "https://phaseo.app/models";
/**
 * A model only counts as news while it is new to the catalogue or newly released. On 2026-11-13 a bulk
 * catalogue edit made 175 models public at once; all had been in the catalogue since September with release
 * dates months old, and every one was announced. Over the 182 earlier announcements, none were both first
 * seen and released more than 14 days before being announced, so 30 days keeps staged launches. 0 = off.
 */
export const DEFAULT_PUBLIC_ANNOUNCEMENT_MAX_AGE_DAYS = 30;
/**
 * More fresh announcements than this in one run means a bulk change rather than launches (the largest real
 * batch so far was 13 Recraft models). They are recorded silently and listed in the private channel instead.
 * 0 = no cap.
 */
export const DEFAULT_PUBLIC_ANNOUNCEMENT_MAX_PER_RUN = 25;
const DAY_MS = 24 * 60 * 60_000;

type PublicModelRow = {
	model_slug: string | null;
	name: string | null;
	lab_slug: string | null;
	hidden: boolean | null;
	status: string | null;
	catalogue_status: string | null;
	released_at?: string | null;
	announced_at?: string | null;
	lab?: { name?: string | null; metadata?: { colour?: string | null } | null } | null;
};

type AnnouncementStateRow = {
	model_slug: string | null;
	status: string | null;
	attempt_count: number | null;
	first_seen_at: string | null;
	announced_at: string | null;
	catalogue_status_snapshot: string | null;
	public_visibility_snapshot: boolean | null;
};

type PendingAnnouncement = {
	modelSlug: string;
	catalogueStatus: string;
	modelName: string;
	labSlug: string;
	creatorName: string;
	creatorColor?: string;
	modelUrl: string;
	imageUrl: string;
	stateAttemptCount: number;
};

export type PublicModelAnnouncementSummary = {
	enabled: boolean;
	executed: boolean;
	baselineInitialized: boolean;
	detected: number;
	notified: number;
	skipped: number;
	pending: number;
	/** Models recorded without a post because they were first seen and released too long ago. */
	tooOld?: number;
	/** Models recorded without a post because the run exceeded the per-run cap. */
	overCap?: number;
	reason?: string | null;
	error?: string | null;
};

function emptySummary(): PublicModelAnnouncementSummary {
	return {
		enabled: false,
		executed: false,
		baselineInitialized: false,
		detected: 0,
		notified: 0,
		skipped: 0,
		pending: 0,
		tooOld: 0,
		overCap: 0,
		reason: null,
		error: null,
	};
}

function normalizeSlug(value: string | null | undefined): string | null {
	if (typeof value !== "string") return null;
	const normalized = value.trim().toLowerCase();
	return normalized || null;
}

function normalizeName(value: string | null | undefined, fallback: string): string {
	if (typeof value === "string" && value.trim()) return value.trim();
	return fallback;
}

function displayLabName(value: string): string {
	return value
		.replace(/[-_]+/g, " ")
		.replace(/\s+/g, " ")
		.trim()
		.replace(/\b\w/g, (character) => character.toUpperCase());
}

function isPublicModel(row: PublicModelRow): boolean {
	if (row.hidden === true) return false;
	const status = row.status?.trim().toLowerCase();
	return !status || !["draft", "disabled", "retired"].includes(status);
}

const RELEASED_CATALOGUE_STATUSES = ["available", "preview", "limited_access"];

function isReleasedCatalogueStatus(value: string | null | undefined): boolean {
	return RELEASED_CATALOGUE_STATUSES.includes(value?.trim().toLowerCase() ?? "");
}

function isNewlyAvailable(
	model: PublicModelRow,
	state: AnnouncementStateRow,
	baselineAt?: number,
): boolean {
	if (state.status !== "baseline" && state.status !== "announced") return false;
	return isPublicModel(model)
		&& isReleasedCatalogueStatus(model.catalogue_status)
		&& (
			!isReleasedCatalogueStatus(state.catalogue_status_snapshot)
			|| state.public_visibility_snapshot === false
			// The old scanner baselined previews added after initialization.
			// Preserve the initial baseline, but recover later skipped releases.
			|| (state.status === "baseline"
				&& state.catalogue_status_snapshot === "preview"
				&& baselineAt !== undefined
				&& Date.parse(state.first_seen_at ?? "") > baselineAt)
		);
}

function readNonNegativeNumber(raw: string | null | undefined, fallback: number): number {
	const value = raw === null || raw === undefined || raw.trim() === "" ? Number.NaN : Number(raw);
	return Number.isFinite(value) && value >= 0 ? value : fallback;
}

/**
 * True when announcing the model now would be old news: we first saw it more than `maxAgeMs` ago and it
 * has no release or announcement date inside that window either. A model new to the catalogue (no state
 * row yet) is never too old, and neither is a staged model whose release date was set at launch.
 */
export function isTooOldToAnnounce(
	model: Pick<PublicModelRow, "released_at" | "announced_at">,
	firstSeenAt: string | null | undefined,
	nowMs: number,
	maxAgeMs: number,
): boolean {
	if (maxAgeMs <= 0) return false;
	const firstSeenMs = Date.parse(firstSeenAt ?? "");
	if (!Number.isFinite(firstSeenMs) || nowMs - firstSeenMs <= maxAgeMs) return false;
	for (const value of [model.released_at, model.announced_at]) {
		const ms = Date.parse(value ?? "");
		if (Number.isFinite(ms) && nowMs - ms <= maxAgeMs) return false;
	}
	return true;
}

/**
 * Records models as handled without announcing them. Rows become `announced` with `announced_at` left
 * as it was (null for a model that was never posted), which marks them suppressed: unlike `baseline`, the
 * legacy preview-recovery branch of `isNewlyAvailable` cannot pick them up and post them on a later run.
 * Snapshots move to the current state. A pending row is only taken when no run holds a live claim on it.
 */
async function recordWithoutAnnouncing(
	runId: string,
	models: PublicModelRow[],
	nowIso: string,
	ensureRun: () => Promise<void>,
): Promise<void> {
	const byStatus = new Map<string, string[]>();
	for (const model of models) {
		const modelSlug = normalizeSlug(model.model_slug);
		if (!modelSlug) continue;
		const catalogueStatus = model.catalogue_status?.trim().toLowerCase() ?? "";
		const slugs = byStatus.get(catalogueStatus) ?? [];
		slugs.push(modelSlug);
		byStatus.set(catalogueStatus, slugs);
	}
	if (byStatus.size === 0) return;

	await ensureRun();
	const supabase = getSupabaseAdmin();
	for (const [catalogueStatus, modelSlugs] of byStatus) {
		for (let offset = 0; offset < modelSlugs.length; offset += PUBLIC_ANNOUNCEMENT_STATE_BATCH_SIZE) {
			const batch = modelSlugs.slice(offset, offset + PUBLIC_ANNOUNCEMENT_STATE_BATCH_SIZE);
			const { error } = await supabase
				.from("model_discovery_public_announcements")
				.update({
					status: "announced",
					catalogue_status_snapshot: catalogueStatus || null,
					public_visibility_snapshot: true,
					claim_run_id: null,
					claim_expires_at: null,
					last_run_id: runId,
					updated_at: nowIso,
				})
				.in("model_slug", batch)
				.in("status", ["baseline", "pending", "announced"])
				// An expired lease belongs to an interrupted run; only a live one is left alone.
				.or(`claim_run_id.is.null,claim_expires_at.lt."${nowIso}"`);
			if (error) throw new Error(error.message || "Failed to record unannounced public models");
		}
	}
}

const OVER_CAP_NOTICE_SAMPLE = 15;

export function buildOverCapNotice(models: Array<{ modelSlug: string }>, maxPerRun: number): string {
	const lines = [
		`Public model announcements held back: ${models.length} models became public in one run, over the cap of ${maxPerRun}.`,
		"They were recorded without a public post. This usually means a bulk catalogue edit; announce any real launches by hand.",
		"",
		...models.slice(0, OVER_CAP_NOTICE_SAMPLE).map((model) => `- ${model.modelSlug}`),
	];
	if (models.length > OVER_CAP_NOTICE_SAMPLE) lines.push(`- ...and ${models.length - OVER_CAP_NOTICE_SAMPLE} more`);
	return lines.join("\n");
}

function modelPath(modelSlug: string): string {
	return modelSlug
		.split("/")
		.map((segment) => segment.trim())
		.filter(Boolean)
		.map((segment) => encodeURIComponent(segment))
		.join("/");
}

function modelUrl(modelSlug: string): string {
	return `${PUBLIC_MODELS_URL}/${modelPath(modelSlug)}`;
}

const MAX_CARD_BYTES = 512 * 1024;

async function fetchModelCards(urls: string[]): Promise<Map<string, Blob>> {
	const images = new Map<string, Blob>();
	await Promise.all(urls.map(async (url) => {
		try {
			const response = await fetch(url, { signal: AbortSignal.timeout(8_000), redirect: "manual" });
			if (!response.ok || response.headers.get("content-type")?.split(";")[0] !== "image/png"
				|| Number(response.headers.get("content-length")) > MAX_CARD_BYTES) {
				await response.body?.cancel();
				return;
			}
			if (!response.body) return;
			const reader = response.body.getReader();
			const chunks: BlobPart[] = [];
			let size = 0;
			while (true) {
				const { value, done } = await reader.read();
				if (done) break;
				size += value.byteLength;
				if (size > MAX_CARD_BYTES) {
					await reader.cancel();
					return;
				}
				chunks.push(value.slice());
			}
			if (size) images.set(url, new Blob(chunks, { type: "image/png" }));
		} catch {
			// Keep the original embed URL if the card is temporarily unavailable.
		}
	}));
	return images;
}

function modelImageUrl(modelSlug: string): string {
	return `https://phaseo.app/og/models/${modelPath(modelSlug)}`;
}

async function loadPublicModels(): Promise<PublicModelRow[]> {
	const supabase = getSupabaseAdmin();
	const rows: PublicModelRow[] = [];

	for (let offset = 0; ; offset += PUBLIC_ANNOUNCEMENT_PAGE_SIZE) {
		const { data, error } = await supabase
			.from("v2_models")
			.select("model_slug,name,lab_slug,hidden,status,catalogue_status,released_at,announced_at,lab:v2_labs!v2_models_lab_slug_fkey(name,metadata)")
			.order("model_slug", { ascending: true })
			.range(offset, offset + PUBLIC_ANNOUNCEMENT_PAGE_SIZE - 1);
		if (error) throw new Error(error.message || "Failed to load public model catalog");

		const page = (data ?? []) as PublicModelRow[];
		rows.push(...page);
		if (page.length < PUBLIC_ANNOUNCEMENT_PAGE_SIZE) break;
	}

	return rows;
}

async function loadAnnouncementState(): Promise<AnnouncementStateRow[]> {
	const supabase = getSupabaseAdmin();
	const rows: AnnouncementStateRow[] = [];

	for (let offset = 0; ; offset += PUBLIC_ANNOUNCEMENT_PAGE_SIZE) {
		const { data, error } = await supabase
			.from("model_discovery_public_announcements")
			.select("model_slug,status,attempt_count,first_seen_at,announced_at,catalogue_status_snapshot,public_visibility_snapshot")
			.order("model_slug", { ascending: true })
			.range(offset, offset + PUBLIC_ANNOUNCEMENT_PAGE_SIZE - 1);
		if (error) throw new Error(error.message || "Failed to load public model announcement state");

		const page = (data ?? []) as AnnouncementStateRow[];
		rows.push(...page);
		if (page.length < PUBLIC_ANNOUNCEMENT_PAGE_SIZE) break;
	}

	return rows;
}

async function insertNewAnnouncementState(
	runId: string,
	models: PublicModelRow[],
	nowIso: string,
	ensureRun: () => Promise<void>,
	baseline = false,
): Promise<void> {
	if (models.length === 0) return;

	const rows = models.flatMap((model) => {
		const modelSlug = normalizeSlug(model.model_slug);
		if (!modelSlug) return [];
		return [{
			model_slug: modelSlug,
			status: baseline || !isPublicModel(model) || !isReleasedCatalogueStatus(model.catalogue_status)
				? "baseline"
				: "pending",
			catalogue_status_snapshot: model.catalogue_status,
			public_visibility_snapshot: isPublicModel(model),
			last_run_id: runId,
			first_seen_at: nowIso,
			updated_at: nowIso,
		}];
	});
	if (rows.length === 0) return;

	await ensureRun();
	const supabase = getSupabaseAdmin();
	const { error } = await supabase
		.from("model_discovery_public_announcements")
		.upsert(rows, { onConflict: "model_slug", ignoreDuplicates: true });
	if (error) throw new Error(error.message || "Failed to persist public model announcement state");
}

async function promoteAvailableAnnouncementState(
	runId: string,
	models: PublicModelRow[],
	nowIso: string,
	ensureRun: () => Promise<void>,
): Promise<void> {
	const modelSlugs: string[] = [];
	for (const model of models) {
		const modelSlug = normalizeSlug(model.model_slug);
		if (!modelSlug) continue;
		modelSlugs.push(modelSlug);
	}
	if (modelSlugs.length === 0) return;

	await ensureRun();
	const supabase = getSupabaseAdmin();
	for (let offset = 0; offset < modelSlugs.length; offset += PUBLIC_ANNOUNCEMENT_STATE_BATCH_SIZE) {
		const batch = modelSlugs.slice(offset, offset + PUBLIC_ANNOUNCEMENT_STATE_BATCH_SIZE);
		const { error } = await supabase
			.from("model_discovery_public_announcements")
			.update({
				status: "pending",
				public_visibility_snapshot: true,
				last_run_id: runId,
				last_error: null,
				updated_at: nowIso,
			})
			.in("model_slug", batch)
			.in("status", ["baseline", "announced"]);
		if (error) throw new Error(error.message || "Failed to promote available model announcement state");
	}
}

async function persistObservedAnnouncementState(
	runId: string,
	models: PublicModelRow[],
	stateBySlug: Map<string, AnnouncementStateRow>,
	nowIso: string,
	ensureRun: () => Promise<void>,
): Promise<void> {
	const updates = new Map<string, string[]>();
	for (const model of models) {
		const modelSlug = normalizeSlug(model.model_slug);
		const state = modelSlug ? stateBySlug.get(modelSlug) : undefined;
		if (!modelSlug || !state || (state.status !== "baseline" && state.status !== "announced") || isNewlyAvailable(model, state)) continue;
		const catalogueStatus = model.catalogue_status ?? "";
		const publicVisibility = isPublicModel(model);
		if (
			(state.catalogue_status_snapshot ?? "") === catalogueStatus
			&& state.public_visibility_snapshot === publicVisibility
		) continue;
		const key = JSON.stringify([catalogueStatus, publicVisibility]);
		const modelSlugs = updates.get(key) ?? [];
		modelSlugs.push(modelSlug);
		updates.set(key, modelSlugs);
	}
	if (updates.size === 0) return;

	await ensureRun();
	const supabase = getSupabaseAdmin();
	for (const [key, modelSlugs] of updates) {
		const [catalogueStatus, publicVisibility] = JSON.parse(key) as [string, boolean];
		for (let offset = 0; offset < modelSlugs.length; offset += PUBLIC_ANNOUNCEMENT_STATE_BATCH_SIZE) {
			const batch = modelSlugs.slice(offset, offset + PUBLIC_ANNOUNCEMENT_STATE_BATCH_SIZE);
			const { error } = await supabase
				.from("model_discovery_public_announcements")
				.update({
					catalogue_status_snapshot: catalogueStatus || null,
					public_visibility_snapshot: publicVisibility,
					last_run_id: runId,
					updated_at: nowIso,
				})
				.in("model_slug", batch)
				.in("status", ["baseline", "announced"]);
			if (error) throw new Error(error.message || "Failed to persist public model announcement observation");
		}
	}
}

async function markPendingRun(
	runId: string,
	models: PendingAnnouncement[],
	nowIso: string,
	ensureRun: () => Promise<void>,
): Promise<PendingAnnouncement[]> {
	if (models.length === 0) return [];
	await ensureRun();
	const supabase = getSupabaseAdmin();
	const { data, error } = await supabase.rpc("claim_model_discovery_public_announcements", {
		p_run_id: runId,
		p_model_slugs: models.map((model) => model.modelSlug),
		p_now: nowIso,
		p_lease_seconds: PUBLIC_ANNOUNCEMENT_CLAIM_LEASE_SECONDS,
	});
	if (error) throw new Error(error.message || "Failed to update public model announcement run state");

	const attemptsBySlug = new Map<string, number>();
	for (const row of (Array.isArray(data) ? data : []) as Array<{ model_slug?: unknown; attempt_count?: unknown }>) {
		const modelSlug = normalizeSlug(typeof row.model_slug === "string" ? row.model_slug : null);
		if (!modelSlug) continue;
		const attemptCount = typeof row.attempt_count === "number" && Number.isFinite(row.attempt_count)
			? Math.max(0, Math.trunc(row.attempt_count))
			: 0;
		attemptsBySlug.set(modelSlug, attemptCount);
	}

	return models.flatMap((model) => {
		const stateAttemptCount = attemptsBySlug.get(model.modelSlug);
		return stateAttemptCount === undefined ? [] : [{ ...model, stateAttemptCount }];
	});
}

async function markAnnounced(
	runId: string,
	models: PendingAnnouncement[],
	nowIso: string,
): Promise<void> {
	if (models.length === 0) return;
	const supabase = getSupabaseAdmin();
	for (const catalogueStatus of RELEASED_CATALOGUE_STATUSES) {
		const modelSlugs = models.filter((model) => model.catalogueStatus === catalogueStatus).map((model) => model.modelSlug);
		if (modelSlugs.length === 0) continue;
		const { error } = await supabase
			.from("model_discovery_public_announcements")
			.update({
				status: "announced",
				catalogue_status_snapshot: catalogueStatus,
				last_run_id: runId,
				announced_at: nowIso,
				last_attempt_at: nowIso,
				last_error: null,
				claim_run_id: null,
				claim_expires_at: null,
				updated_at: nowIso,
			})
			.in("model_slug", modelSlugs)
			.eq("claim_run_id", runId);
		if (error) throw new Error(error.message || "Failed to mark public model announcements delivered");
	}
}

async function markAttemptFailed(
	runId: string,
	models: PendingAnnouncement[],
	errorMessage: string,
	nowIso: string,
): Promise<void> {
	if (models.length === 0) return;
	const supabase = getSupabaseAdmin();
	for (const model of models) {
		const { error } = await supabase
			.from("model_discovery_public_announcements")
			.update({
				status: "pending",
				last_run_id: runId,
				last_attempt_at: nowIso,
				attempt_count: model.stateAttemptCount + 1,
				last_error: errorMessage.slice(0, 2_000),
				claim_run_id: null,
				claim_expires_at: null,
				updated_at: nowIso,
			})
			.eq("model_slug", model.modelSlug)
			.eq("claim_run_id", runId);
		if (error) throw new Error(error.message || "Failed to persist public model announcement attempt");
	}
}

function toNotification(model: PublicModelRow, stateAttemptCount: number): PendingAnnouncement | null {
	const modelSlug = normalizeSlug(model.model_slug);
	if (!modelSlug || !isPublicModel(model) || !isReleasedCatalogueStatus(model.catalogue_status)) return null;
	const labSlug = normalizeSlug(model.lab_slug) ?? modelSlug.split("/")[0] ?? "phaseo";
	return {
		modelSlug,
		catalogueStatus: model.catalogue_status?.trim().toLowerCase() ?? "",
		modelName: normalizeName(model.name, modelSlug),
		labSlug,
		creatorName: model.lab?.name?.trim() || displayLabName(labSlug),
		creatorColor: model.lab?.metadata?.colour?.trim() || undefined,
		modelUrl: modelUrl(modelSlug),
		imageUrl: modelImageUrl(modelSlug),
		stateAttemptCount,
	};
}

export async function runPublicModelAnnouncementCheck(args: {
	runId: string;
	notify: boolean;
	ensureRun?: () => Promise<void>;
}): Promise<PublicModelAnnouncementSummary> {
	const summary = emptySummary();
	const ensureRun = args.ensureRun ?? (async () => {});
	const notificationsDisabled = toBool(
		readBindingEnv(["MODEL_UPDATES_NOTIFICATIONS_DISABLED"]) ?? "false",
		false,
	);
	const webhookUrl = readBindingEnv(["DISCORD_WEBHOOK_NEW_MODELS_PUBLIC"]);
	summary.enabled = !notificationsDisabled && Boolean(webhookUrl);

	try {
		const [models, stateRows] = await Promise.all([loadPublicModels(), loadAnnouncementState()]);
		summary.executed = true;
		const stateBySlug = new Map(
			stateRows.flatMap((row) => {
				const modelSlug = normalizeSlug(row.model_slug);
				return modelSlug ? [[modelSlug, row] as const] : [];
			}),
		);

		if (stateRows.length === 0) {
			summary.baselineInitialized = true;
			await insertNewAnnouncementState(args.runId, models, new Date().toISOString(), ensureRun, true);
			return summary;
		}

		const nowMs = Date.now();
		const nowIso = new Date(nowMs).toISOString();
		const maxAgeMs = readNonNegativeNumber(
			readBindingEnv(["PUBLIC_MODEL_ANNOUNCEMENT_MAX_AGE_DAYS"]),
			DEFAULT_PUBLIC_ANNOUNCEMENT_MAX_AGE_DAYS,
		) * DAY_MS;
		const maxPerRun = Math.floor(readNonNegativeNumber(
			readBindingEnv(["PUBLIC_MODEL_ANNOUNCEMENT_MAX_PER_RUN"]),
			DEFAULT_PUBLIC_ANNOUNCEMENT_MAX_PER_RUN,
		));
		const firstSeenTimes = stateRows.map((row) => Date.parse(row.first_seen_at ?? "")).filter(Number.isFinite);
		const baselineAt = firstSeenTimes.length > 0 ? Math.min(...firstSeenTimes) : undefined;
		const newModels: PublicModelRow[] = [];
		const newlyAvailableModels: PublicModelRow[] = [];
		const skippedModels: PublicModelRow[] = [];
		// Models that would be announced but are old news: newly available or still pending, yet first seen
		// and released outside the age window.
		const tooOldModels: PublicModelRow[] = [];
		const tooOldSlugs = new Set<string>();
		for (const model of models) {
			const modelSlug = normalizeSlug(model.model_slug);
			if (!modelSlug || stateBySlug.has(modelSlug)) continue;
			if (isPublicModel(model) && isReleasedCatalogueStatus(model.catalogue_status)) newModels.push(model);
			else skippedModels.push(model);
		}
		for (const model of models) {
			const modelSlug = normalizeSlug(model.model_slug);
			const state = modelSlug ? stateBySlug.get(modelSlug) : undefined;
			if (!modelSlug || !state) continue;
			const newlyAvailable = isNewlyAvailable(model, state, baselineAt);
			const stillPending = state.status === "pending" && isPublicModel(model) && isReleasedCatalogueStatus(model.catalogue_status);
			if (!newlyAvailable && !stillPending) continue;
			if (isTooOldToAnnounce(model, state.first_seen_at, nowMs, maxAgeMs)) {
				tooOldModels.push(model);
				tooOldSlugs.add(modelSlug);
			} else if (newlyAvailable) {
				newlyAvailableModels.push(model);
			}
		}

		summary.detected = newModels.length + newlyAvailableModels.length;
		summary.skipped = skippedModels.length;
		summary.tooOld = tooOldModels.length;
		await insertNewAnnouncementState(args.runId, [...newModels, ...skippedModels], nowIso, ensureRun);
		await persistObservedAnnouncementState(args.runId, models, stateBySlug, nowIso, ensureRun);
		await promoteAvailableAnnouncementState(args.runId, newlyAvailableModels, nowIso, ensureRun);
		await recordWithoutAnnouncing(args.runId, tooOldModels, nowIso, ensureRun);

		const newModelSlugs = new Set(
			[...newModels, ...newlyAvailableModels].flatMap((model) => {
				const modelSlug = normalizeSlug(model.model_slug);
				return modelSlug ? [modelSlug] : [];
			}),
		);
		const pendingModels = models.flatMap((model) => {
			const modelSlug = normalizeSlug(model.model_slug);
			if (!modelSlug || !isPublicModel(model) || !isReleasedCatalogueStatus(model.catalogue_status)) return [];
			if (tooOldSlugs.has(modelSlug)) return [];
			const state = stateBySlug.get(modelSlug);
			if (state?.status !== "pending" && !newModelSlugs.has(modelSlug)) {
				return [];
			}
			return toNotification(model, Number.isFinite(state?.attempt_count) ? Number(state?.attempt_count) : 0) ?? [];
		});

		summary.pending = pendingModels.length;
		if (pendingModels.length === 0) return summary;

		if (!args.notify) {
			summary.reason = "notifications disabled for this run";
			return summary;
		}
		if (notificationsDisabled) {
			summary.reason = "disabled by MODEL_UPDATES_NOTIFICATIONS_DISABLED";
			return summary;
		}
		if (!webhookUrl) {
			summary.reason = "missing DISCORD_WEBHOOK_NEW_MODELS_PUBLIC";
			return summary;
		}
		if (maxPerRun > 0 && pendingModels.length > maxPerRun) {
			// A bulk change, not a launch: record every model silently and tell the team privately instead.
			const pendingSlugs = new Set(pendingModels.map((model) => model.modelSlug));
			await recordWithoutAnnouncing(
				args.runId,
				models.filter((model) => pendingSlugs.has(normalizeSlug(model.model_slug) ?? "")),
				new Date().toISOString(),
				ensureRun,
			);
			summary.overCap = pendingModels.length;
			summary.pending = 0;
			summary.reason = `${pendingModels.length} models exceeded the per-run cap of ${maxPerRun}; recorded without announcing`;
			const privateNotice = await deliverPrivateModelDiscoveryMessage(
				buildOverCapNotice(pendingModels, maxPerRun),
			).catch((error: unknown) => ({ delivered: false, skipped: false, error: error instanceof Error ? error.message : String(error) }));
			if (privateNotice.error) console.warn("[model-discovery] Over-cap notice failed:", privateNotice.error);
			return summary;
		}

		let recheckSkipped = 0;
		for (let index = 0; index < pendingModels.length; index += PUBLIC_ANNOUNCEMENT_BATCH_SIZE) {
			// Start each lease only when this batch is ready to download and send.
			const candidates = pendingModels.slice(index, index + PUBLIC_ANNOUNCEMENT_BATCH_SIZE);
			const claimedModels = await markPendingRun(args.runId, candidates, new Date().toISOString(), ensureRun);
			if (!claimedModels.length) continue;
			let batch = claimedModels;
			try {
				const images = await fetchModelCards(batch.map((model) => model.imageUrl));
				// Recheck the authoritative public-catalog policy immediately before disclosure.
				const visibility = await Promise.all(batch.map(async model => {
					const { data, error } = await getSupabaseAdmin().rpc("catalog_model_is_public", { p_model_slug: model.modelSlug });
					if (error) throw new Error("Public model visibility check failed");
					return data === true;
				}));
				const privateModels = batch.filter((_, position) => !visibility[position]);
				if (privateModels.length > 0) {
					// Back to baseline as not public (the status CHECK has no "skipped"), so the model is
					// announced once it really becomes public.
					const { error } = await getSupabaseAdmin().from("model_discovery_public_announcements")
						.update({ status: "baseline", public_visibility_snapshot: false, claim_run_id: null, claim_expires_at: null, updated_at: new Date().toISOString() })
						.in("model_slug", privateModels.map(model => model.modelSlug)).eq("claim_run_id", args.runId);
					if (error) throw new Error("Failed to release private model announcement claims");
					summary.skipped += privateModels.length;
					recheckSkipped += privateModels.length;
				}
				batch = batch.filter((_, position) => visibility[position]);
				if (batch.length === 0) continue;
				const payload = buildPublicModelAnnouncementPayload(
					batch.map((model) => ({
						modelId: model.modelSlug,
						modelName: model.modelName,
						modelUrl: model.modelUrl,
						imageUrl: model.imageUrl,
						creatorId: model.labSlug,
						creatorName: model.creatorName,
						creatorColor: model.creatorColor,
						...(model.catalogueStatus === "limited_access" ? { changeSummaryLines: ["Limited access"] } : {}),
					})),
					readBindingEnv(["DISCORD_ROLE_ID"]),
					{
						username: PUBLIC_MODEL_DISCOVERY_USERNAME,
						avatarUrl: PUBLIC_MODEL_DISCOVERY_AVATAR_URL,
						latestModelsUrl: PUBLIC_MODELS_URL,
						includeMentions: true,
						maxModelEmbeds: PUBLIC_ANNOUNCEMENT_BATCH_SIZE,
					},
				);
				await sendDiscordWebhookPayload(webhookUrl, payload, images);
				await markAnnounced(args.runId, batch, new Date().toISOString());
				summary.notified += batch.length;
			} catch (error) {
				const reason = error instanceof Error ? error.message : String(error);
				summary.error = reason;
				await markAttemptFailed(
					args.runId,
					claimedModels,
					reason,
					new Date().toISOString(),
				);
				break;
			}
		}

		summary.pending = Math.max(0, pendingModels.length - summary.notified - recheckSkipped);
		return summary;
	} catch (error) {
		summary.error = error instanceof Error ? error.message : String(error);
		return summary;
	}
}
