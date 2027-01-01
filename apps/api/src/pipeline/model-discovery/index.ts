// Purpose: Run model discovery on a schedule and persist compact state in Supabase.
// Why: Replace filesystem snapshots with durable DB state for Cloudflare Worker cron runs.
// How: Poll provider model endpoints, diff against DB, notify on changes, and prune stale rows.
// Notifications: private operator alerts and public catalog announcements are separate workflows.

import { getBindings, getSupabaseAdmin } from "@/runtime/env";
import {
	asRecord,
	assertSafeDiscoverySnapshot,
	buildProviderApiModelSnapshotDiff,
	canonicalProviderId,
	addedModelMaxAgeMs,
	confirmModelRemovals,
	providerModelCreatedAtMs,
	removalConfirmAfterMs,
	splitAddedModelsByAge,
	createSharedProviderModelsFetcher,
	computeConfiguredModelCoverageFingerprint,
	diffModelIds,
	extractProviderApiModelSnapshot,
	extractProviderModels,
	type ProviderModelsPayloadFetcher,
	getDiscordProviderFamilyId,
	hasDiscordNotifiableChanges,
	hasProviderApiSnapshotValue,
	loadConfiguredProviderModelIds,
	loadLatestConfiguredCoverageState,
	loadLatestDiscordNotificationFingerprint,
	loadPricingPageStates,
	readBindingEnv,
	officialDiscoveryKey,
	resolveDiscoveryApiKey,
	runPricingMonitorCheck,
	shouldRunPricingMonitor,
	savePricingPageStates,
	summarizeMissingConfiguredProviderModels,
	saveDiscordNotificationFingerprint,
	toBool,
	toInt,
} from "./helpers";
import {
	computePrivateModelDiscoveryFingerprint,
	sendPrivateModelDiscoveryNotification,
	buildFullPrivateAlertText,
} from "./private-model-discovery-notifications";
import {
	fetchPricingTableSnapshots,
	hasPricingSourceChanged,
	nextRecentFingerprints,
	type PricingTableSnapshot,
} from "./pricing-tables";
import {
	emptyVeniceChangelogSummary,
	runVeniceChangelogCheck,
	VENICE_CHANGELOG_STATE_ID,
	type VeniceChangelogCheckResult,
	type VeniceChangelogMonitorSummary,
} from "./venice-changelog";
import {
	seenModelRefreshIntervalMs,
	shouldWriteSeenModel,
	storedModelsAreCurrent,
	type SeenModelWritePolicy,
	type StoredSeenModel,
} from "./seen-model-writes";
import { catalogueProviderId, documentationProviders } from "./first-party-models";
import { activeRouteProviders, weeklyCoverage, weeklySlot } from "./weekly-coverage";
import { MODEL_DISCOVERY_PROVIDERS, type ProviderConfig } from "./providers";
import {
	loadProviderStatuses,
	redactProviderError,
	runProviderHealthCheck,
	type ProviderCheckOutcome,
	type ProviderHealthSummary,
} from "./provider-health";
import {
	DEFAULT_MODEL_DISCOVERY_CONCURRENCY,
	mapWithConcurrency,
	normalizeModelDiscoveryConcurrency,
} from "./concurrency";
import {
	runPublicModelAnnouncementCheck,
	type PublicModelAnnouncementSummary,
} from "./public-model-catalog-announcements";

export {
	DEFAULT_MODEL_DISCOVERY_CONCURRENCY,
	MAX_MODEL_DISCOVERY_CONCURRENCY,
	normalizeModelDiscoveryConcurrency,
} from "./concurrency";

type DiscoveryTrigger = "scheduled" | "manual";

type RunArgs = {
	trigger: DiscoveryTrigger;
	source: string;
	scheduledAtIso?: string;
	shardIndex?: number;
	shardCount?: number;
	concurrency?: number;
	notify?: boolean;
	prune?: boolean;
};

type ProviderChange = {
	providerId: string;
	providerName: string;
	previousCount: number;
	currentCount: number;
	added: string[];
	removed: string[];
};

type DiscoveredModel = {
	id: string;
	modelDetails: Record<string, unknown>;
	pricingDetails: unknown | null;
};

type ProviderApiModelSnapshot = {
	contextLength: number | null;
	maxCompletionTokens: number | null;
	pricingDetails: unknown | null;
	pricingFingerprint: string | null;
};

type PricingRuleRow = {
	rule_id: string | null;
	provider_id: string | null;
	api_model_id: string | null;
	capability_id: string | null;
	pricing_plan: string | null;
	meter: string | null;
	price_per_unit: number | string | null;
	currency: string | null;
	effective_from: string | null;
	effective_to: string | null;
	updated_at: string | null;
};

type PricingProviderChange = {
	providerId: string;
	updates: number;
	samples: string[];
};

type PricingCursor = {
	updatedAt: string;
	ruleIdsAtTimestamp: string[];
};

type PricingMonitorSummary = {
	enabled: boolean;
	executed: boolean;
	baselineInitialized: boolean;
	cursorUpdatedAt: string | null;
	ruleIdsAtTimestamp?: string[];
	updatesDetected: number;
	providersChanged: number;
	providerChanges: PricingProviderChange[];
	error?: string | null;
};

type ProviderApiPricingMonitorSummary = {
	enabled: boolean;
	executed: boolean;
	baselineInitialized: boolean;
	modelsWithPricing: number;
	providersWithoutPricing: string[];
	updatesDetected: number;
	providersChanged: number;
	providerChanges: PricingProviderChange[];
	error?: string | null;
};

type ConfiguredModelCoverageMonitorSummary = {
	enabled: boolean;
	executed: boolean;
	providersChecked: number;
	updatesDetected: number;
	providersChanged: number;
	providerChanges: PricingProviderChange[];
	fingerprint: string | null;
	error?: string | null;
};

type ModelDiscoveryReviewQueueSummary = {
	itemsDetected: number;
	error?: string | null;
};

type PricingTableMonitorSummary = {
	enabled: boolean;
	executed: boolean;
	baselineInitialized: boolean;
	sourcesChecked: number;
	updatesDetected: number;
	providerChanges: PricingTableSnapshot[];
	sources: PricingTableSnapshot[];
	errors: string[];
	error?: string | null;
};

type ConfiguredModelCoverageState = {
	fingerprint: string | null;
	fallbackFingerprint: string | null;
};

type ProviderResult =
	| {
			providerId: string;
			providerName: string;
			status: "success";
			modelCount: number;
			durationMs: number;
			change: ProviderChange | null;
			/** True when the provider's first check was deferred, so none of its models were written. */
			firstCheckDeferred?: boolean;
			/** Fingerprint of the /models response this result reflects; null when it is not reusable. */
			payloadFingerprint?: string | null;
			/** True when the response matched the last processed one and extraction was skipped. */
			unchangedPayload?: boolean;
	  }
	| {
			providerId: string;
			providerName: string;
			status: "skipped";
			reason: string;
	  }
	| {
			providerId: string;
			providerName: string;
			status: "error";
			reason: string;
			durationMs: number;
	  };

type DiscoveryRunSummary = {
	runId: string;
	trigger: DiscoveryTrigger;
	source: string;
	discoveryConcurrency: number;
	startedAt: string;
	finishedAt: string;
	providersTotal: number;
	providersSuccess: number;
	providersSkipped: number;
	providersError: number;
	changesDetected: number;
	staleModelsDeleted: number;
	seenModels: SeenModelWriteSummary;
	/** Newly listed models recorded but not announced because the provider created them long ago. */
	oldAdditionsIgnored: number;
	results: ProviderResult[];
	changes: ProviderChange[];
	statePersisted: boolean;
	persistenceDeferredReason?: string | null;
	pricingMonitor: PricingMonitorSummary;
	providerApiPricingMonitor: ProviderApiPricingMonitorSummary;
	pricingTableMonitor: PricingTableMonitorSummary;
	veniceChangelogMonitor: VeniceChangelogMonitorSummary;
	configuredModelCoverageMonitor: ConfiguredModelCoverageMonitorSummary;
	reviewQueue: ModelDiscoveryReviewQueueSummary;
	publicModelAnnouncements: PublicModelAnnouncementSummary;
	providerHealth: ProviderHealthSummary;
	notificationFingerprint: string | null;
	/** Full text of the change alert this run delivered, if any. */
	alertText: string | null;
};

type SupabaseSeenModelRow = {
	provider_id: string;
	model_id: string;
	watch_snapshot?: unknown;
	removal_pending?: boolean;
	last_seen_at?: string | null;
};

type ConfiguredProviderModelRow = {
	provider_id: string | null;
	provider_model_slug: string | null;
	api_model_id: string | null;
};

type RunStatus = "completed" | "completed_with_errors" | "failed";

type SeenModelWriteSummary = {
	/** Rows upserted this sweep: new, changed, resurfaced, or due their periodic last_seen_at refresh. */
	written: number;
	/** Current models whose stored row was already up to date. */
	unchanged: number;
	/** Providers whose /models response matched the last processed one, so extraction was skipped. */
	unchangedProviders: number;
};

const DISCOVERY_TIMEOUT_MS = 30_000;
const DEFAULT_RETENTION_DAYS = 7;
export const DEFAULT_MODEL_DISCOVERY_SHARD_SIZE = 20;
export const MAX_MODEL_DISCOVERY_SHARD_SIZE = 25;
const UPSERT_BATCH_SIZE = 500;
const MAX_DISCORD_LINES = 30;
const MAX_LIST_ITEMS = 8;
const MAX_SUMMARY_MODEL_SAMPLES = 5;
const MAX_PRICING_PROVIDER_LINES = 20;
const MAX_PRICING_SAMPLE_LINES = 6;
const MAX_PRICING_ROWS = 5_000;
const PRICING_PAGE_SIZE = 500;
const SEEN_MODELS_PAGE_SIZE = 1_000;
const RUNS_RETENTION_DAYS = 5;
/** Runs that sent an alert keep its text this long, so false positives can be counted over weeks. */
export const ALERT_RUNS_RETENTION_DAYS = 60;
/** Stored alert text is capped; Discord carries the same alert in full. */
export const MAX_STORED_ALERT_CHARS = 20_000;
const PRICING_KEY_PATTERN = /(price|pricing|cost|billing|currency|rate|meter|unit|token)/i;
const PRICING_EXTRACTION_MAX_DEPTH = 4;
const MAX_SAMPLE_TEXT_LENGTH = 180;
const PROVIDER_ID_ALIASES: Record<string, string> = {
	"alibaba-cloud": "alibaba",
	"xai": "spacex-ai",
	"atlas-cloud": "atlascloud",
};
const PROVIDER_API_PRICING_WATCH_PROVIDER_IDS = new Set<string>([
	"ai21",
	"akashml",
	"aion-labs",
	"ambient",
	"arcee-ai",
	"atlascloud",
	"baseten",
	"chutes",
	"cloudflare",
	"crossmodel",
	"deepinfra",
	"digitalocean",
	"empiriolabs",
	"nebius-token-factory",
	"elevenlabs",
	"fastrouter",
	"gmicloud",
	"groq",
	"inception",
	"llmgateway",
	"nearai",
	"nextbit",
	"novita",
	"novita-ai",
	"openrouter",
	"orcarouter",
	"ovhcloud",
	"pareto-inference",
	"spacex-ai",
	"together",
	"venice",
	"vercel",
	"weights-and-biases",
	"fastino",
	"poe",
	"requesty",
	"zenmux",
]);

const PROVIDERS: ProviderConfig[] = MODEL_DISCOVERY_PROVIDERS;


export function getModelDiscoveryProviderCount(): number {
	return PROVIDERS.length;
}

export function normalizeModelDiscoveryShardSize(shardSize: number): number {
	const normalized = Math.max(1, Math.floor(shardSize));
	return Math.min(normalized, MAX_MODEL_DISCOVERY_SHARD_SIZE);
}

export function getModelDiscoveryShardCount(shardSize: number): number {
	const normalizedSize = normalizeModelDiscoveryShardSize(shardSize);
	const providerFamilyCount = new Set(
		PROVIDERS.map((provider) => getDiscordProviderFamilyId(provider.providerId))
	).size;
	return Math.max(1, Math.ceil(providerFamilyCount / normalizedSize));
}

function selectProvidersForShard(args: RunArgs): ProviderConfig[] {
	if (args.shardIndex === undefined && args.shardCount === undefined) {
		return PROVIDERS;
	}
	if (args.shardIndex === undefined || args.shardCount === undefined) {
		throw new Error("Both shardIndex and shardCount are required when sharding model discovery");
	}

	const shardIndex = Math.floor(args.shardIndex);
	const shardCount = Math.floor(args.shardCount);
	if (!Number.isFinite(shardIndex) || !Number.isFinite(shardCount)) {
		throw new Error("Invalid shard arguments");
	}
	if (shardCount < 1) throw new Error("shardCount must be >= 1");
	if (shardIndex < 0 || shardIndex >= shardCount) {
		throw new Error(`shardIndex ${shardIndex} out of range for shardCount ${shardCount}`);
	}
	if (shardCount === 1) return PROVIDERS;

	const familyIndexes = new Map<string, number>();
	for (const provider of PROVIDERS) {
		const familyId = getDiscordProviderFamilyId(provider.providerId);
		if (!familyIndexes.has(familyId)) familyIndexes.set(familyId, familyIndexes.size);
	}

	return PROVIDERS.filter((provider) => {
		const familyIndex = familyIndexes.get(getDiscordProviderFamilyId(provider.providerId));
		return familyIndex !== undefined && familyIndex % shardCount === shardIndex;
	});
}

async function insertRunStart(runId: string, args: RunArgs, startedAt: string): Promise<void> {
	const supabase = getSupabaseAdmin();
	const { error } = await supabase.from("model_discovery_runs").insert({
		id: runId,
		trigger: args.trigger,
		source: args.source,
		scheduled_at: args.scheduledAtIso ?? null,
		status: "running",
		started_at: startedAt,
	});
	if (error) throw new Error(error.message || "Failed to insert model discovery run row");
}

// A scheduled Worker invocation cannot outlive 15 minutes, so an older scheduled run
// still marked "running" lost its worker before it could record an outcome. Manual
// runs (scripts/model-discovery) have no such limit and are left alone.
const ABANDONED_RUN_AFTER_MS = 30 * 60 * 1000;
export const ABANDONED_RUN_ERROR = "abandoned: the worker stopped before the run recorded an outcome";

/** Closes runs whose worker died mid-run; best effort, never blocks discovery. */
export async function closeAbandonedRuns(now: Date, currentRunId: string): Promise<number> {
	try {
		const { data, error } = await getSupabaseAdmin()
			.from("model_discovery_runs")
			.update({ status: "failed", finished_at: now.toISOString(), error: ABANDONED_RUN_ERROR })
			.eq("status", "running")
			.eq("trigger", "scheduled")
			.lt("started_at", new Date(now.getTime() - ABANDONED_RUN_AFTER_MS).toISOString())
			.neq("id", currentRunId)
			.select("id");
		if (error) throw new Error(error.message || "Failed to close abandoned model discovery runs");
		const closed = Array.isArray(data) ? data.length : 0;
		if (closed > 0) console.warn("[model-discovery] Closed abandoned runs:", closed);
		return closed;
	} catch (error) {
		console.warn("[model-discovery] Could not close abandoned runs:", error instanceof Error ? error.message : String(error));
		return 0;
	}
}

function joinDeliveredHealthTexts(texts: readonly string[]): string | null {
	return texts.length > 0 ? texts.join("\n\n") : null;
}

function capAlertText(text: string | null | undefined): string | undefined {
	const trimmed = text?.trim();
	if (!trimmed) return undefined;
	if (trimmed.length <= MAX_STORED_ALERT_CHARS) return trimmed;
	let end = MAX_STORED_ALERT_CHARS - 1;
	// Never keep a high surrogate whose low half was cut off: Postgres rejects it in jsonb.
	const last = trimmed.charCodeAt(end - 1);
	if (last >= 0xd800 && last <= 0xdbff) end -= 1;
	return `${trimmed.slice(0, end)}…`;
}

/**
 * The alerts this run delivered, as operators saw them. Present only when something was sent; its
 * presence is what keeps the run past the normal retention (see pruneOldRuns). The T3 watcher thread
 * may add its verdict under `alert.review`.
 */
export function buildStoredAlert(summary: Pick<DiscoveryRunSummary, "alertText" | "providerHealth">): Record<string, string> | undefined {
	const changes = capAlertText(summary.alertText);
	const providerHealth = capAlertText(summary.providerHealth.alertText);
	if (!changes && !providerHealth) return undefined;
	return { ...(changes ? { changes } : {}), ...(providerHealth ? { providerHealth } : {}) };
}

function compactSummary(summary: DiscoveryRunSummary, extra: { notificationError?: string | null; error?: string | null } = {}): Record<string, unknown> {
	const { alertText: _healthAlertText, ...providerHealth } = summary.providerHealth;
	// Persist only state that later runs read back (fingerprints, cursors,
	// coverage baselines) plus counters for triage. Per-provider result arrays
	// are intentionally not stored.
	return {
		discoveryConcurrency: summary.discoveryConcurrency,
		statePersisted: summary.statePersisted,
		seenModels: summary.seenModels,
		oldAdditionsIgnored: summary.oldAdditionsIgnored,
		persistenceDeferredReason: summary.persistenceDeferredReason ?? undefined,
		notificationFingerprint: summary.notificationFingerprint ?? undefined,
		pricingMonitor: {
			executed: summary.pricingMonitor.executed,
			baselineInitialized: summary.pricingMonitor.baselineInitialized,
			cursorUpdatedAt: summary.pricingMonitor.cursorUpdatedAt,
			ruleIdsAtTimestamp: summary.pricingMonitor.ruleIdsAtTimestamp ?? [],
			updatesDetected: summary.pricingMonitor.updatesDetected,
			providersChanged: summary.pricingMonitor.providersChanged,
			error: summary.pricingMonitor.error ?? undefined,
		},
		providerApiPricingMonitor: {
			baselineInitialized: summary.providerApiPricingMonitor.baselineInitialized,
			updatesDetected: summary.providerApiPricingMonitor.updatesDetected,
			providersChanged: summary.providerApiPricingMonitor.providersChanged,
			error: summary.providerApiPricingMonitor.error ?? undefined,
		},
		pricingTableMonitor: {
			updatesDetected: summary.pricingTableMonitor.updatesDetected,
			errorsCount: summary.pricingTableMonitor.errors.length,
			error: summary.pricingTableMonitor.error ?? undefined,
		},
		veniceChangelogMonitor: {
			executed: summary.veniceChangelogMonitor.executed,
			baselineInitialized: summary.veniceChangelogMonitor.baselineInitialized,
			unchanged: summary.veniceChangelogMonitor.unchanged,
			entriesParsed: summary.veniceChangelogMonitor.entriesParsed,
			newEntries: summary.veniceChangelogMonitor.newEntries,
			updatesDetected: summary.veniceChangelogMonitor.updatesDetected,
			actionsNeeded: summary.veniceChangelogMonitor.items.filter((item) => item.actions.length > 0).length,
			error: summary.veniceChangelogMonitor.error ?? undefined,
		},
		configuredModelCoverageMonitor: {
			executed: summary.configuredModelCoverageMonitor.executed,
			providersChecked: summary.configuredModelCoverageMonitor.providersChecked,
			providerChanges: summary.configuredModelCoverageMonitor.providerChanges.map((provider) => ({
				providerId: provider.providerId,
				updates: provider.updates,
				samples: provider.samples.slice(0, MAX_SUMMARY_MODEL_SAMPLES),
			})),
			fingerprint: summary.configuredModelCoverageMonitor.fingerprint,
			error: summary.configuredModelCoverageMonitor.error ?? undefined,
		},
		reviewQueue: summary.reviewQueue,
		publicModelAnnouncements: summary.publicModelAnnouncements,
		providerHealth,
		alert: buildStoredAlert(summary),
		notificationError: extra.notificationError ?? undefined,
		error: extra.error ?? undefined,
	};
}

async function updateRunFinish(summary: DiscoveryRunSummary, status: RunStatus, extra: { notificationError?: string | null; error?: string | null } = {}): Promise<void> {
	const supabase = getSupabaseAdmin();
	const { error } = await supabase
		.from("model_discovery_runs")
		.update({
			status,
			finished_at: summary.finishedAt,
			providers_total: summary.providersTotal,
			providers_success: summary.providersSuccess,
			providers_skipped: summary.providersSkipped,
			providers_error: summary.providersError,
			changes_count: summary.changesDetected,
			stale_models_deleted: summary.staleModelsDeleted,
			summary: compactSummary(summary, extra),
			error: extra.error ?? null,
		})
		.eq("id", summary.runId);
	if (error) throw new Error(error.message || "Failed to update model discovery run row");
}

type SeenModelUpsertRow = {
	provider_id: string;
	provider_name: string;
	model_id: string;
	watch_snapshot: ProviderApiModelSnapshot;
	model_details: null;
	pricing_details: null;
	last_seen_at: string;
	last_run_id: string;
	removal_pending: boolean;
};

type SeenModelDeleteRow = {
	provider_id: string;
	model_id: string;
};

type SeenModelPendingRemovalRow = SeenModelDeleteRow;

type PreviousProviderModels = {
	modelIds: string[];
	pendingRemovalIds: Set<string>;
	providerApiSnapshotByModelId: Map<string, ProviderApiModelSnapshot>;
	storedByModelId: Map<string, StoredSeenModel>;
};

type PreviousModelsState = {
	byProvider: Map<string, PreviousProviderModels>;
	providerApiSnapshotReadyByProvider: Set<string>;
};

type ProviderProcessingResult = {
	result: ProviderResult;
	currentModelIds: string[] | null;
	upsertRows: SeenModelUpsertRow[];
	deleteRows: SeenModelDeleteRow[];
	pendingRemovalRows: SeenModelPendingRemovalRow[];
	change: ProviderChange | null;
	providerApiPricingChange: PricingProviderChange | null;
	providerApiModelsWithPricing: number;
	providerApiPricingBaselineInitialized: boolean;
	providerApiProviderWithoutPricing: boolean;
	/** Current models whose stored row was already up to date, so no write was needed. */
	unchangedModelCount: number;
	/** Newly listed models not announced because the provider's `created` date is too old. */
	oldAdditionsIgnored: string[];
};

function emptyProviderProcessingResult(result: ProviderResult): ProviderProcessingResult {
	return {
		result,
		currentModelIds: null,
		upsertRows: [],
		deleteRows: [],
		pendingRemovalRows: [],
		change: null,
		providerApiPricingChange: null,
		providerApiModelsWithPricing: 0,
		providerApiPricingBaselineInitialized: false,
		providerApiProviderWithoutPricing: false,
		unchangedModelCount: 0,
		oldAdditionsIgnored: [],
	};
}

export type ProviderFirstCheckDecision = "report" | "baseline" | "defer";

/**
 * Decides how to treat a provider's listed models when nothing is stored for it. Only a provider whose
 * last recorded successful check inside the retention window listed zero models (AI21) reports its first
 * models; anything else with no stored models is a baseline, including a provider whose rows were pruned
 * after a long outage and one whose earlier success was never persisted. When the status needed to tell
 * these apart could not be read (`null`), the provider's rows are not written this sweep, so the next
 * sweep decides instead of guessing.
 */
export function providerFirstCheckDecision(
	previousModelIds: readonly string[],
	checkedEmptyWithinRetention: boolean | null,
): ProviderFirstCheckDecision {
	if (previousModelIds.length > 0) return "report";
	if (checkedEmptyWithinRetention === null) return "defer";
	return checkedEmptyWithinRetention ? "report" : "baseline";
}

async function processProvider(
	provider: ProviderConfig,
	previousState: PreviousModelsState,
	runId: string,
	checkedEmptyWithinRetention: boolean | null,
	writePolicy: SeenModelWritePolicy,
	fetchPayload: ProviderModelsPayloadFetcher,
	/** Fingerprint of the response last processed and persisted for this provider, if any. */
	processedPayloadFingerprint: string | null,
	/** How long a model must stay missing before its removal is confirmed. */
	removalConfirmMs: number,
	/** Newly listed models the provider created longer ago than this are recorded but not announced. */
	addedMaxAgeMs = 0,
): Promise<ProviderProcessingResult> {
	const requiresApiKey = !["none", "optional_bearer"].includes(provider.authStyle ?? "bearer");
	const apiKey = resolveDiscoveryApiKey(provider) ?? officialDiscoveryKey(provider);
	if (requiresApiKey && !apiKey) {
		return emptyProviderProcessingResult({
			providerId: provider.providerId,
			providerName: provider.providerName,
			status: "skipped",
			reason: `Missing env: ${(provider.apiKeyEnv ?? []).join(" | ")}`,
		});
	}

	const hasProviderApiSnapshotBaseline = previousState.providerApiSnapshotReadyByProvider.has(provider.providerId);
	const providerApiPricingBaselineInitialized =
		PROVIDER_API_PRICING_WATCH_PROVIDER_IDS.has(provider.providerId) && !hasProviderApiSnapshotBaseline;
	const providerStarted = Date.now();

	try {
		const response = await fetchPayload(provider, apiKey);
		const previousProviderState = previousState.byProvider.get(provider.providerId);
		const previousModelIds = previousProviderState?.modelIds ?? [];
		// Most lists are byte-identical between sweeps; extracting them again is the bulk of a sweep's CPU.
		if (
			response.fingerprint !== null &&
			response.fingerprint === processedPayloadFingerprint &&
			previousProviderState &&
			storedModelsAreCurrent(previousProviderState.storedByModelId.values(), writePolicy)
		) {
			let storedModelsWithPricing = 0;
			for (const stored of previousProviderState.storedByModelId.values()) {
				if (asRecord(stored.snapshot)?.pricingFingerprint) storedModelsWithPricing += 1;
			}
			return {
				...emptyProviderProcessingResult({
					providerId: provider.providerId,
					providerName: provider.providerName,
					status: "success",
					modelCount: previousModelIds.length,
					durationMs: Date.now() - providerStarted,
					change: null,
					payloadFingerprint: response.fingerprint,
					unchangedPayload: true,
				}),
				currentModelIds: previousModelIds,
				providerApiModelsWithPricing: storedModelsWithPricing,
				providerApiPricingBaselineInitialized,
				providerApiProviderWithoutPricing:
					PROVIDER_API_PRICING_WATCH_PROVIDER_IDS.has(provider.providerId) && storedModelsWithPricing === 0,
				unchangedModelCount: previousModelIds.length,
			};
		}
		const discoveredModels = extractProviderModels(provider, response);
		const currentModelIds = discoveredModels.map((model) => model.id);
		assertSafeDiscoverySnapshot(provider.providerId, previousModelIds, currentModelIds);
		const modelIdDiff = diffModelIds(previousModelIds, currentModelIds);
		// A pending row's last_seen_at is when it first went missing, so it dates the unbroken absence.
		const pendingSinceMs = new Map<string, number | null>();
		for (const modelId of previousProviderState?.pendingRemovalIds ?? []) {
			const lastSeenAt = previousProviderState?.storedByModelId.get(modelId)?.lastSeenAt;
			const parsed = lastSeenAt ? Date.parse(lastSeenAt) : Number.NaN;
			pendingSinceMs.set(modelId, Number.isFinite(parsed) ? parsed : null);
		}
		const { confirmed: removed, provisional: provisionalRemovals } = confirmModelRemovals(
			modelIdDiff.removed,
			pendingSinceMs,
			{ nowMs: writePolicy.nowMs, confirmAfterMs: removalConfirmMs },
		);
		// A provider's first successful check records a baseline rather than announcing every model it
		// lists as new, as the pricing and public-announcement monitors already do. Without this, a
		// provider that starts working (a fixed key name, a new host) floods the review queue.
		const firstCheck = providerFirstCheckDecision(previousModelIds, checkedEmptyWithinRetention);
		if (firstCheck !== "report" && currentModelIds.length > 0) {
			console.log(
				firstCheck === "baseline"
					? "[model-discovery] Recorded provider baseline:"
					: "[model-discovery] Deferred provider baseline until provider status loads:",
				provider.providerId,
				currentModelIds.length,
			);
		}
		const createdAtById = new Map(
			discoveredModels.map((model) => [model.id, providerModelCreatedAtMs(model.modelDetails, writePolicy.nowMs)]),
		);
		const { reported: added, ignoredOld: oldAdditionsIgnored } = splitAddedModelsByAge(
			firstCheck === "report" ? modelIdDiff.added : [],
			(modelId) => createdAtById.get(modelId) ?? null,
			{ nowMs: writePolicy.nowMs, maxAgeMs: addedMaxAgeMs },
		);
		if (oldAdditionsIgnored.length > 0) {
			console.log(
				"[model-discovery] Recorded re-listed models without announcing them:",
				provider.providerId,
				oldAdditionsIgnored.slice(0, MAX_SUMMARY_MODEL_SAMPLES).join(", "),
			);
		}
		const nowIso = new Date().toISOString();
		const upsertRows: SeenModelUpsertRow[] = [];
		const deleteRows: SeenModelDeleteRow[] = removed.map((modelId) => ({
			provider_id: provider.providerId,
			model_id: modelId,
		}));
		const pendingRemovalRows: SeenModelPendingRemovalRow[] = provisionalRemovals.map((modelId) => ({
			provider_id: provider.providerId,
			model_id: modelId,
		}));
		const watchSnapshotsById = new Map<string, ProviderApiModelSnapshot>();
		let providerModelsWithPricing = 0;
		let unchangedModelCount = 0;

		for (const model of discoveredModels) {
			const watchSnapshot = extractProviderApiModelSnapshot(
				provider.providerId,
				model.modelDetails,
				model.pricingDetails,
			);
			watchSnapshotsById.set(model.id, watchSnapshot);
			if (watchSnapshot.pricingFingerprint) providerModelsWithPricing += 1;
			if (firstCheck === "defer") continue;
			if (!shouldWriteSeenModel(previousProviderState?.storedByModelId.get(model.id), watchSnapshot, writePolicy)) {
				unchangedModelCount += 1;
				continue;
			}
			upsertRows.push({
				provider_id: provider.providerId,
				provider_name: provider.providerName,
				model_id: model.id,
				watch_snapshot: watchSnapshot,
				model_details: null,
				pricing_details: null,
				last_seen_at: nowIso,
				last_run_id: runId,
				removal_pending: false,
			});
		}

		let providerApiPricingChange: PricingProviderChange | null = null;
		if (hasProviderApiSnapshotBaseline && PROVIDER_API_PRICING_WATCH_PROVIDER_IDS.has(provider.providerId)) {
			// Ignored re-listings have no stored snapshot either, so diffing them would report a pricing change.
			const addedModelIds = new Set([...added, ...oldAdditionsIgnored]);
			for (const model of discoveredModels) {
				if (addedModelIds.has(model.id)) continue;
				const previousSnapshot = previousProviderState?.providerApiSnapshotByModelId.get(model.id) ?? {
					contextLength: null,
					maxCompletionTokens: null,
					pricingDetails: null,
					pricingFingerprint: null,
				};
				const currentSnapshot = watchSnapshotsById.get(model.id) ?? extractProviderApiModelSnapshot(
					provider.providerId,
					model.modelDetails,
					model.pricingDetails,
				);
				const snapshotDiff = buildProviderApiModelSnapshotDiff(previousSnapshot, currentSnapshot);
				if (snapshotDiff.length === 0) continue;

				providerApiPricingChange ??= {
					providerId: provider.providerId,
					updates: 0,
					samples: [],
				};
				providerApiPricingChange.updates += 1;
				if (providerApiPricingChange.samples.length < MAX_PRICING_SAMPLE_LINES) {
					providerApiPricingChange.samples.push(`${model.id} | ${snapshotDiff.join("; ")}`);
				}
			}
		}

		const change =
			added.length === 0 && removed.length === 0
				? null
				: {
					providerId: provider.providerId,
					providerName: provider.providerName,
					previousCount: previousModelIds.length,
					currentCount: currentModelIds.length,
					added,
					removed,
				};

		return {
			result: {
				providerId: provider.providerId,
				providerName: provider.providerName,
				status: "success",
				modelCount: currentModelIds.length,
				durationMs: Date.now() - providerStarted,
				change,
				firstCheckDeferred: firstCheck === "defer",
				// A deferred first check wrote nothing, so its response must not count as processed.
				payloadFingerprint: firstCheck === "defer" ? null : response.fingerprint,
			},
			currentModelIds,
			upsertRows,
			deleteRows,
			pendingRemovalRows,
			change,
			providerApiPricingChange,
			providerApiModelsWithPricing: providerModelsWithPricing,
			providerApiPricingBaselineInitialized,
			providerApiProviderWithoutPricing:
				PROVIDER_API_PRICING_WATCH_PROVIDER_IDS.has(provider.providerId) && providerModelsWithPricing === 0,
			unchangedModelCount,
			oldAdditionsIgnored,
		};
	} catch (error) {
		return emptyProviderProcessingResult({
			providerId: provider.providerId,
			providerName: provider.providerName,
			status: "error",
			reason: redactProviderError(error instanceof Error ? error.message : String(error), apiKey),
			durationMs: Date.now() - providerStarted,
		});
	}
}

/**
 * Maps a provider result onto the health outcome it records. A success counts as recorded only when its
 * models were persisted: the sweep's state was saved and the provider's first check was not deferred. Its
 * response fingerprint is only recorded then too, because a later sweep may skip extraction when it matches.
 */
export function toProviderCheckOutcome(result: ProviderResult, statePersisted = true): ProviderCheckOutcome {
	return {
		providerId: result.providerId,
		providerName: result.providerName,
		status: result.status === "success" ? "ok" : result.status,
		reason: result.status === "success" ? null : result.reason,
		modelCount: result.status === "success" ? result.modelCount : null,
		durationMs: result.status === "skipped" ? null : result.durationMs,
		recorded: result.status === "success" ? statePersisted && !result.firstCheckDeferred : true,
		payloadFingerprint: result.status !== "success" ? null : statePersisted ? result.payloadFingerprint ?? null : undefined,
	};
}

async function upsertModelDiscoveryReviewItems(
	runId: string,
	source: string,
	changes: ProviderChange[],
): Promise<number> {
	const detectedAt = new Date().toISOString();
	const rows = changes.flatMap((change) => [
		...change.added.map((modelId) => ({
			dedupe_key: JSON.stringify([change.providerId, "added", modelId]),
			run_id: runId,
			source,
			provider_id: change.providerId,
			provider_name: change.providerName,
			model_id: modelId,
			change_type: "added" as const,
			details: {
				previousCount: change.previousCount,
				currentCount: change.currentCount,
				detectedAt,
			},
			last_detected_at: detectedAt,
		})),
		...change.removed.map((modelId) => ({
			dedupe_key: JSON.stringify([change.providerId, "removed", modelId]),
			run_id: runId,
			source,
			provider_id: change.providerId,
			provider_name: change.providerName,
			model_id: modelId,
			change_type: "removed" as const,
			details: {
				previousCount: change.previousCount,
				currentCount: change.currentCount,
				detectedAt,
			},
			last_detected_at: detectedAt,
		})),
	]);
	if (rows.length === 0) return 0;

	const supabase = getSupabaseAdmin();
	for (let index = 0; index < rows.length; index += UPSERT_BATCH_SIZE) {
		const { error } = await supabase.rpc("upsert_model_discovery_review_items", {
			p_rows: rows.slice(index, index + UPSERT_BATCH_SIZE),
		});
		if (error) throw new Error(error.message || "Failed to persist model discovery review items");
	}
	return rows.length;
}

function parseWatchSnapshot(value: unknown): ProviderApiModelSnapshot | null {
	const record = asRecord(value);
	if (!record) return null;
	return {
		contextLength: typeof record.contextLength === "number" && Number.isFinite(record.contextLength)
			? Math.trunc(record.contextLength)
			: null,
		maxCompletionTokens: typeof record.maxCompletionTokens === "number" && Number.isFinite(record.maxCompletionTokens)
			? Math.trunc(record.maxCompletionTokens)
			: null,
		pricingDetails: record.pricingDetails ?? null,
		pricingFingerprint: typeof record.pricingFingerprint === "string" && record.pricingFingerprint.trim()
			? record.pricingFingerprint
			: null,
	};
}

export async function fetchPreviousModelsByProviders(providerIds: string[]): Promise<PreviousModelsState> {
	const map = new Map<string, PreviousProviderModels>();
	for (const providerId of providerIds) {
		map.set(providerId, {
			modelIds: [],
			pendingRemovalIds: new Set<string>(),
			providerApiSnapshotByModelId: new Map<string, ProviderApiModelSnapshot>(),
			storedByModelId: new Map<string, StoredSeenModel>(),
		});
	}
	if (providerIds.length === 0) {
		return { byProvider: map, providerApiSnapshotReadyByProvider: new Set<string>() };
	}

	const supabase = getSupabaseAdmin();
	const rows: SupabaseSeenModelRow[] = [];
	for (let offset = 0; ; offset += SEEN_MODELS_PAGE_SIZE) {
		const { data, error } = await supabase
			.from("model_discovery_seen_models")
			.select("provider_id,model_id,watch_snapshot,removal_pending,last_seen_at")
			.in("provider_id", providerIds)
			.order("provider_id", { ascending: true })
			.order("model_id", { ascending: true })
			.range(offset, offset + SEEN_MODELS_PAGE_SIZE - 1);

		if (error) {
			throw new Error(error.message || "Failed to load previous discovered models");
		}

		const page = (data ?? []) as SupabaseSeenModelRow[];
		rows.push(...page);
		if (page.length < SEEN_MODELS_PAGE_SIZE) break;
	}

	const providerApiSnapshotReadyByProvider = new Set<string>();

	for (const row of rows) {
		if (typeof row.provider_id !== "string" || typeof row.model_id !== "string") continue;
		const state = map.get(row.provider_id);
		if (!state) continue;
		state.modelIds.push(row.model_id);
		if (row.removal_pending === true) state.pendingRemovalIds.add(row.model_id);
		state.storedByModelId.set(row.model_id, {
			snapshot: row.watch_snapshot ?? null,
			lastSeenAt: typeof row.last_seen_at === "string" ? row.last_seen_at : null,
			removalPending: row.removal_pending === true,
		});
		if (PROVIDER_API_PRICING_WATCH_PROVIDER_IDS.has(row.provider_id)) {
			const snapshot = parseWatchSnapshot(row.watch_snapshot);
			if (snapshot) {
				state.providerApiSnapshotByModelId.set(row.model_id, snapshot);
				if (hasProviderApiSnapshotValue(snapshot)) {
					providerApiSnapshotReadyByProvider.add(row.provider_id);
				}
			}
		}
	}

	for (const [, state] of map) {
		state.modelIds.sort((a, b) => a.localeCompare(b));
	}

	return { byProvider: map, providerApiSnapshotReadyByProvider };
}

// Postgres rejects an INSERT ... ON CONFLICT DO UPDATE that touches one key twice, which would
// abort persistence for every provider in the run. Keep the first row per key; rows arrive in
// provider order, so the winner is deterministic.
export function dedupeSeenModelRows(
	rows: SeenModelUpsertRow[],
	onDuplicate?: (row: SeenModelUpsertRow) => void,
): SeenModelUpsertRow[] {
	const byKey = new Map<string, SeenModelUpsertRow>();
	for (const row of rows) {
		const key = JSON.stringify([row.provider_id, row.model_id]);
		if (byKey.has(key)) onDuplicate?.(row);
		else byKey.set(key, row);
	}
	return Array.from(byKey.values());
}

async function upsertCurrentModels(allRows: SeenModelUpsertRow[]): Promise<void> {
	const droppedByProvider = new Map<string, number>();
	const rows = dedupeSeenModelRows(allRows, (row) => {
		droppedByProvider.set(row.provider_id, (droppedByProvider.get(row.provider_id) ?? 0) + 1);
	});
	if (droppedByProvider.size > 0) {
		// Provider ids and counts only, so the duplicate source is visible without logging model lists.
		console.warn("model_discovery_duplicate_rows_dropped", {
			count: allRows.length - rows.length,
			providers: Object.fromEntries([...droppedByProvider].sort(([a], [b]) => a.localeCompare(b))),
		});
	}
	if (rows.length === 0) return;
	const supabase = getSupabaseAdmin();

	for (let i = 0; i < rows.length; i += UPSERT_BATCH_SIZE) {
		const batch = rows.slice(i, i + UPSERT_BATCH_SIZE);
		const { error } = await supabase
			.from("model_discovery_seen_models")
			.upsert(batch, { onConflict: "provider_id,model_id" });
		if (error) throw new Error(error.message || "Failed to persist discovered models");
	}
}

async function deleteRemovedModels(rows: SeenModelDeleteRow[]): Promise<number> {
	if (rows.length === 0) return 0;

	const supabase = getSupabaseAdmin();
	const modelIdsByProvider = new Map<string, string[]>();

	for (const row of rows) {
		const existing = modelIdsByProvider.get(row.provider_id) ?? [];
		existing.push(row.model_id);
		modelIdsByProvider.set(row.provider_id, existing);
	}

	let deletedCount = 0;
	for (const [providerId, modelIds] of modelIdsByProvider.entries()) {
		for (let index = 0; index < modelIds.length; index += UPSERT_BATCH_SIZE) {
			const batch = modelIds.slice(index, index + UPSERT_BATCH_SIZE);
			const { data, error } = await supabase
				.from("model_discovery_seen_models")
				.delete()
				.eq("provider_id", providerId)
				.in("model_id", batch)
				.select("model_id");

			if (error) {
				throw new Error(error.message || "Failed to remove deleted discovered models");
			}

			deletedCount += Array.isArray(data) ? data.length : 0;
		}
	}

	return deletedCount;
}

export async function markPendingModelRemovals(rows: SeenModelPendingRemovalRow[]): Promise<void> {
	if (rows.length === 0) return;
	const supabase = getSupabaseAdmin();
	const modelIdsByProvider = new Map<string, string[]>();
	for (const row of rows) {
		const modelIds = modelIdsByProvider.get(row.provider_id) ?? [];
		modelIds.push(row.model_id);
		modelIdsByProvider.set(row.provider_id, modelIds);
	}
	for (const [providerId, modelIds] of modelIdsByProvider) {
		for (let index = 0; index < modelIds.length; index += UPSERT_BATCH_SIZE) {
			const { error } = await supabase
				.from("model_discovery_seen_models")
				.update({ removal_pending: true, last_seen_at: new Date().toISOString() })
				.eq("provider_id", providerId)
				.in("model_id", modelIds.slice(index, index + UPSERT_BATCH_SIZE));
			if (error) throw new Error(error.message || "Failed to mark provisional model removals");
		}
	}
}

async function pruneOldRows(cutoffIso: string): Promise<number> {
	const supabase = getSupabaseAdmin();
	const { data, error } = await supabase
		.from("model_discovery_seen_models")
		.delete()
		.lt("last_seen_at", cutoffIso)
		.select("provider_id");
	if (error) throw new Error(error.message || "Failed to prune stale discovered models");
	return Array.isArray(data) ? data.length : 0;
}

async function pruneOldRuns(cutoffIso: string, alertCutoffIso: string): Promise<void> {
	const supabase = getSupabaseAdmin();
	// Runs without an alert go after the normal window; runs that sent one keep its text for longer.
	const quiet = await supabase
		.from("model_discovery_runs")
		.delete()
		.lt("started_at", cutoffIso)
		.is("summary->alert", null);
	if (quiet.error) throw new Error(quiet.error.message || "Failed to prune old model discovery runs");
	const alerted = await supabase
		.from("model_discovery_runs")
		.delete()
		.lt("started_at", alertCutoffIso);
	if (alerted.error) throw new Error(alerted.error.message || "Failed to prune old alerted model discovery runs");
}

// Official pricing pages change a few times a month, and the catalogue sync that acts on them runs
// hourly, so scheduled sweeps check them on the top-of-hour tick (always a discovery tick) only.
export function shouldCheckPricingPages(args: RunArgs, startedAt: Date): boolean {
	if (!shouldRunPricingMonitor(args)) return false;
	if (args.trigger !== "scheduled") return true;
	const anchor = args.scheduledAtIso ? new Date(args.scheduledAtIso) : startedAt;
	return Number.isFinite(anchor.getTime()) && anchor.getUTCMinutes() === 0;
}

function shouldPruneRunsDaily(args: RunArgs, startedAt: Date): boolean {
	if (args.trigger !== "scheduled") return false;
	if (args.shardIndex !== undefined && args.shardIndex !== 0) return false;
	const anchor = args.scheduledAtIso ? new Date(args.scheduledAtIso) : startedAt;
	if (!Number.isFinite(anchor.getTime())) return false;
	const hour = anchor.getUTCHours();
	const minute = anchor.getUTCMinutes();
	return hour === 0 && minute < 10;
}

export async function runModelDiscoveryJob(args: RunArgs): Promise<DiscoveryRunSummary> {
	const startedAt = new Date();
	const runId = crypto.randomUUID();
	const retentionDays = toInt(readBindingEnv(["MODEL_DISCOVERY_RETENTION_DAYS"]) ?? String(DEFAULT_RETENTION_DAYS), DEFAULT_RETENTION_DAYS);
	const staleCutoff = new Date(startedAt.getTime() - retentionDays * 24 * 60 * 60 * 1000).toISOString();
	const runsCutoff = new Date(startedAt.getTime() - RUNS_RETENTION_DAYS * 24 * 60 * 60 * 1000).toISOString();
	const alertRunsCutoff = new Date(startedAt.getTime() - ALERT_RUNS_RETENTION_DAYS * 24 * 60 * 60 * 1000).toISOString();
	const shouldPrune = args.prune ?? true;
	const shouldNotify = args.notify ?? true;
	const providers = selectProvidersForShard(args);
	const discoveryConcurrency = normalizeModelDiscoveryConcurrency(
		args.concurrency ??
			toInt(
				readBindingEnv(["MODEL_DISCOVERY_CONCURRENCY"]) ??
					String(DEFAULT_MODEL_DISCOVERY_CONCURRENCY),
				DEFAULT_MODEL_DISCOVERY_CONCURRENCY,
			),
	);
	const pricingEnabled = toBool(readBindingEnv(["PRICING_MONITOR_ENABLED"]) ?? "false", false);
	const pricingExecuted = pricingEnabled && shouldRunPricingMonitor(args);
	const pricingPageExecuted = toBool(readBindingEnv(["PRICING_PAGE_MONITOR_ENABLED"]) ?? "true", true)
		&& shouldCheckPricingPages(args, startedAt);
	const seenModelWritePolicy: SeenModelWritePolicy = {
		nowMs: startedAt.getTime(),
		refreshIntervalMs: seenModelRefreshIntervalMs(retentionDays),
	};
	const removalConfirmMs = removalConfirmAfterMs(readBindingEnv(["MODEL_DISCOVERY_REMOVAL_CONFIRM_MINUTES"]));
	const addedMaxAgeMs = addedModelMaxAgeMs(readBindingEnv(["MODEL_DISCOVERY_ADDED_MAX_AGE_DAYS"]));

	await insertRunStart(runId, args, startedAt.toISOString());
	await closeAbandonedRuns(startedAt, runId);
	let deliveredNotificationFingerprint: string | null = null;
	// Hoisted with the fingerprint so a run that fails after delivering still records what it sent.
	let alertText: string | null = null;
	// Provider-health batch texts, filled as each is delivered; outlives any later failure in the run.
	const deliveredHealthTexts: string[] = [];

	try {
		const results: ProviderResult[] = [];
		const changes: ProviderChange[] = [];
		const upsertRows: SeenModelUpsertRow[] = [];
		const deleteRows: SeenModelDeleteRow[] = [];
		const pendingRemovalRows: SeenModelPendingRemovalRow[] = [];
		const discoveredModelIdsByProvider = new Map<string, string[]>();
		const previousState = await fetchPreviousModelsByProviders(providers.map((provider) => provider.providerId));
		const previousProviderStatuses = await loadProviderStatuses().catch((error: unknown) => {
			console.warn("[model-discovery] Could not load provider status:", error instanceof Error ? error.message : String(error));
			return null;
		});
		const staleCutoffMs = Date.parse(staleCutoff);
		// last_success_at and model_count only move on successes whose models were persisted, so a recent
		// empty one proves the provider listed nothing rather than that its rows were never written.
		const checkedEmptyWithinRetention = (providerId: string): boolean | null => {
			if (!previousProviderStatuses) return null;
			const status = previousProviderStatuses.get(providerId);
			const lastSuccessMs = Date.parse(status?.last_success_at ?? "");
			return status?.model_count === 0 && Number.isFinite(lastSuccessMs) && lastSuccessMs >= staleCutoffMs;
		};
		const processedPayloadFingerprint = (providerId: string): string | null => {
			const status = previousProviderStatuses?.get(providerId);
			return status?.status === "ok" ? status.payload_fingerprint ?? null : null;
		};
		const providerApiPricingChangesByProvider = new Map<string, PricingProviderChange>();
		const providerApiProvidersWithoutPricing = new Set<string>();
		let providerApiModelsWithPricing = 0;
		let providerApiPricingBaselineInitialized = false;
		let unchangedSeenModels = 0;
		let oldAdditionsIgnored = 0;
		const fetchPayload = createSharedProviderModelsFetcher();
		const providerProcessingResults = await mapWithConcurrency(
			providers,
			discoveryConcurrency,
			(provider) => processProvider(
				provider,
				previousState,
				runId,
				checkedEmptyWithinRetention(provider.providerId),
				seenModelWritePolicy,
				fetchPayload,
				processedPayloadFingerprint(provider.providerId),
				removalConfirmMs,
				addedMaxAgeMs,
			),
		);

		// Merge in provider order, not completion order, so stored summaries and
		// notifications stay stable while the network calls run concurrently.
		for (const processed of providerProcessingResults) {
			results.push(processed.result);
			upsertRows.push(...processed.upsertRows);
			deleteRows.push(...processed.deleteRows);
			pendingRemovalRows.push(...processed.pendingRemovalRows);
			if (processed.currentModelIds) {
				const providerId = processed.result.providerId;
				discoveredModelIdsByProvider.set(providerId, processed.currentModelIds);
			}
			if (processed.change) changes.push(processed.change);
			if (processed.providerApiPricingChange) {
				providerApiPricingChangesByProvider.set(
					processed.providerApiPricingChange.providerId,
					processed.providerApiPricingChange,
				);
			}
			providerApiModelsWithPricing += processed.providerApiModelsWithPricing;
			providerApiPricingBaselineInitialized ||= processed.providerApiPricingBaselineInitialized;
			unchangedSeenModels += processed.unchangedModelCount;
			oldAdditionsIgnored += processed.oldAdditionsIgnored.length;
			if (processed.providerApiProviderWithoutPricing) {
				providerApiProvidersWithoutPricing.add(processed.result.providerId);
			}
		}

		let reviewQueue: ModelDiscoveryReviewQueueSummary = { itemsDetected: 0 };
		if (changes.length > 0) {
			try {
				reviewQueue.itemsDetected = await upsertModelDiscoveryReviewItems(runId, args.source, changes);
			} catch (error) {
				reviewQueue.error = error instanceof Error ? error.message : String(error);
				console.error("[model-discovery] Review queue persistence failed:", reviewQueue.error);
			}
		}

		let publicModelAnnouncements: PublicModelAnnouncementSummary = {
			enabled: false,
			executed: false,
			baselineInitialized: false,
			detected: 0,
			notified: 0,
			skipped: 0,
			pending: 0,
			error: null,
		};
		// Scheduled release checks run independently each minute so they do not
		// wait for the slower provider discovery sweep to finish.
		if (args.trigger !== "scheduled") {
			try {
				publicModelAnnouncements = await runPublicModelAnnouncementCheck({
					runId,
					notify: shouldNotify,
				});
			} catch (error) {
				const reason = error instanceof Error ? error.message : String(error);
				publicModelAnnouncements.error = reason;
				console.error("[model-discovery] Public model announcement check failed:", reason);
			}
		}

		let pricingMonitor: PricingMonitorSummary = {
			enabled: pricingEnabled,
			executed: pricingExecuted,
			baselineInitialized: false,
			cursorUpdatedAt: null,
			updatesDetected: 0,
			providersChanged: 0,
			providerChanges: [],
		};
		let providerApiPricingMonitor: ProviderApiPricingMonitorSummary = {
			enabled: true,
			executed: true,
			baselineInitialized: providerApiPricingBaselineInitialized,
			modelsWithPricing: providerApiModelsWithPricing,
			providersWithoutPricing: Array.from(providerApiProvidersWithoutPricing).sort(),
			updatesDetected: 0,
			providersChanged: 0,
			providerChanges: [],
		};
		let pricingTableMonitor: PricingTableMonitorSummary = {
			enabled: pricingPageExecuted,
			executed: false,
			baselineInitialized: false,
			sourcesChecked: 0,
			updatesDetected: 0,
			providerChanges: [],
			sources: [],
			errors: [],
		};
		let configuredModelCoverageMonitor: ConfiguredModelCoverageMonitorSummary = {
			enabled: true,
			executed: false,
			providersChecked: 0,
			updatesDetected: 0,
			providersChanged: 0,
			providerChanges: [],
			fingerprint: null,
		};

		const veniceChangelogMonitor = emptyVeniceChangelogSummary(pricingPageExecuted);
		let veniceChangelogStateToSave: VeniceChangelogCheckResult["stateToSave"] = null;
		let pricingPageStates: Awaited<ReturnType<typeof loadPricingPageStates>> | null = null;
		let pricingPageSnapshotsToSave: Array<PricingTableSnapshot & { recentFingerprints: string[] }> = [];
		if (pricingExecuted) {
			try {
				pricingMonitor = await runPricingMonitorCheck();
			} catch (error) {
				const reason = error instanceof Error ? error.message : String(error);
				pricingMonitor.error = reason;
				console.error("[model-discovery] Pricing monitor failed:", reason);
			}
		}
		if (pricingPageExecuted) {
			pricingTableMonitor.executed = true;
			try {
				const previousPages = await loadPricingPageStates();
				pricingPageStates = previousPages;
				const previousContentByProvider = new Map(
					Array.from(previousPages.values(), (row) => [row.provider_id, row.content_lines] as const)
				);
				const { snapshots: sources, errors } = await fetchPricingTableSnapshots(previousContentByProvider);
				pricingTableMonitor.sources = sources;
				pricingTableMonitor.errors = errors;
				pricingTableMonitor.sourcesChecked = sources.length;
				pricingTableMonitor.baselineInitialized = sources.some(
					(source) => previousPages.get(canonicalProviderId(source.providerId))?.source_url !== source.sourceUrl
				);
				pricingTableMonitor.providerChanges = sources.filter((source) => {
					const previous = previousPages.get(canonicalProviderId(source.providerId));
					return hasPricingSourceChanged(previous, source);
				});
				pricingTableMonitor.updatesDetected = pricingTableMonitor.providerChanges.length;
				// State is persisted only after notifications succeed so a delivery
				// failure never silently swallows a pricing-page change. Unchanged
				// pages keep their row; only new or changed sources are written.
				// Each written row keeps the fingerprints it replaced, so switching back to one is not reported.
				pricingPageSnapshotsToSave = sources.flatMap((source) => {
					const previous = previousPages.get(canonicalProviderId(source.providerId));
					if (previous?.source_url === source.sourceUrl && previous.fingerprint === source.fingerprint) return [];
					return [{ ...source, recentFingerprints: nextRecentFingerprints(previous, source) }];
				});
			} catch (error) {
				const reason = error instanceof Error ? error.message : String(error);
				pricingTableMonitor.error = reason;
				console.error("[model-discovery] Pricing table monitor failed:", reason);
			}
			// Venice's changelog carries removal dates and cancelled removals that `/models` never shows.
			// It shares the pricing pages' hourly cadence and state table (one row, seen entry keys as content).
			try {
				const states = pricingPageStates ?? await loadPricingPageStates();
				const result = await runVeniceChangelogCheck({ previous: states.get(VENICE_CHANGELOG_STATE_ID) });
				Object.assign(veniceChangelogMonitor, result.summary);
				veniceChangelogStateToSave = result.stateToSave;
			} catch (error) {
				const reason = error instanceof Error ? error.message : String(error);
				veniceChangelogMonitor.executed = true;
				veniceChangelogMonitor.error = reason;
				console.error("[model-discovery] Venice changelog monitor failed:", reason);
			}
		}
		const providerChanges = Array.from(providerApiPricingChangesByProvider.values())
			.sort((a, b) => b.updates - a.updates || a.providerId.localeCompare(b.providerId));
		providerApiPricingMonitor.providerChanges = providerChanges;
		providerApiPricingMonitor.providersChanged = providerChanges.length;
		providerApiPricingMonitor.updatesDetected = providerChanges.reduce(
			(total, providerChange) => total + providerChange.updates,
			0
		);
		let weeklyConfigured: Map<string, Set<string>> | null = null;
		// Documentation lists are partial. Never infer missing API routes from them.
		const apiListings = new Map(discoveredModelIdsByProvider);
		for (const provider of documentationProviders) apiListings.delete(provider.providerId);
		if (discoveredModelIdsByProvider.size > 0) {
			configuredModelCoverageMonitor.executed = true;
			configuredModelCoverageMonitor.providersChecked = apiListings.size;
			try {
				const configuredModelIdsByProvider = await loadConfiguredProviderModelIds(
					Array.from(discoveredModelIdsByProvider.keys(), catalogueProviderId)
				);
				weeklyConfigured = configuredModelIdsByProvider;
				const providerChanges = summarizeMissingConfiguredProviderModels({
					discoveredModelIdsByProvider: apiListings,
					configuredModelIdsByProvider,
				});
				configuredModelCoverageMonitor.providerChanges = providerChanges;
				configuredModelCoverageMonitor.providersChanged = providerChanges.length;
				configuredModelCoverageMonitor.updatesDetected = providerChanges.reduce(
					(total, providerChange) => total + providerChange.updates,
					0
				);
				configuredModelCoverageMonitor.fingerprint =
					computeConfiguredModelCoverageFingerprint(providerChanges);
			} catch (error) {
				const reason = error instanceof Error ? error.message : String(error);
				configuredModelCoverageMonitor.error = reason;
				console.error("[model-discovery] Configured model coverage monitor failed:", reason);
			}
		}

		let configuredModelCoverageNotificationSummary = configuredModelCoverageMonitor;
		if (
			configuredModelCoverageMonitor.executed &&
			!configuredModelCoverageMonitor.error &&
			configuredModelCoverageMonitor.updatesDetected > 0 &&
			configuredModelCoverageMonitor.providerChanges.length > 0
		) {
			try {
				const previousConfiguredCoverage = await loadLatestConfiguredCoverageState(args.source);
				if (previousConfiguredCoverage) {
					const currentFingerprint =
						configuredModelCoverageMonitor.fingerprint ??
						computeConfiguredModelCoverageFingerprint(configuredModelCoverageMonitor.providerChanges);
					const currentFallbackFingerprint = computeConfiguredModelCoverageFingerprint(
						configuredModelCoverageMonitor.providerChanges,
						MAX_SUMMARY_MODEL_SAMPLES
					);
					const changed = previousConfiguredCoverage.fingerprint
						? previousConfiguredCoverage.fingerprint !== currentFingerprint
						: previousConfiguredCoverage.fallbackFingerprint !== currentFallbackFingerprint;
					if (!changed) {
						configuredModelCoverageNotificationSummary = {
							...configuredModelCoverageMonitor,
							updatesDetected: 0,
							providersChanged: 0,
							providerChanges: [],
						};
					}
				}
			} catch (error) {
				const reason = error instanceof Error ? error.message : String(error);
				console.error("[model-discovery] Failed to compare configured model coverage state:", reason);
			}
		}

		let notificationError: string | null = null;
		let notificationFingerprint: string | null = null;
		let notificationSummary: {
			delivered: boolean;
			skipped: boolean;
			reason?: string | null;
			error?: string | null;
		} = {
			delivered: false,
			skipped: true,
			reason: shouldNotify ? "not attempted" : "notifications disabled",
		};
		const notificationInput = {
			modelChanges: changes,
			pricing: pricingMonitor,
			providerApiPricing: providerApiPricingMonitor,
			pricingTable: pricingTableMonitor,
			configuredModelCoverage: configuredModelCoverageNotificationSummary,
			veniceChangelog: veniceChangelogMonitor,
		};
		const hasNotifiableChanges = hasDiscordNotifiableChanges(notificationInput);
		if (shouldNotify && hasNotifiableChanges) {
			try {
				notificationFingerprint = await computePrivateModelDiscoveryFingerprint(notificationInput);
				let previousFingerprint: string | null = null;
				try {
					previousFingerprint = await loadLatestDiscordNotificationFingerprint(args.source);
				} catch (error) {
					console.error(
						"[model-discovery] Failed to compare Discord notification fingerprint:",
						error instanceof Error ? error.message : String(error),
					);
				}

				if (notificationFingerprint && notificationFingerprint === previousFingerprint) {
					notificationSummary = { delivered: true, skipped: true, reason: "duplicate notification fingerprint" };
					console.log("[model-discovery] Discord notification skipped: duplicate notification fingerprint");
				} else {
					notificationSummary = await sendPrivateModelDiscoveryNotification(notificationInput, {
						runId,
						source: args.source,
					});
					notificationError = notificationSummary.error ?? null;
					if (!notificationSummary.delivered) notificationFingerprint = null;
					else if (!notificationSummary.skipped) alertText = buildFullPrivateAlertText(notificationInput);
				}
				if (notificationSummary.delivered && notificationFingerprint) {
					deliveredNotificationFingerprint = notificationFingerprint;
					await saveDiscordNotificationFingerprint(runId, notificationFingerprint);
				}
			} catch (error) {
				notificationFingerprint = deliveredNotificationFingerprint;
				notificationError = error instanceof Error ? error.message : String(error);
				console.error("[model-discovery] Discord notification failed:", notificationError);
			}
		}

		const requiresNotificationDelivery = shouldNotify && hasNotifiableChanges;
		const notificationDelivered = !requiresNotificationDelivery || notificationSummary.delivered;
		const persistenceDeferredReason = !notificationDelivered
			? notificationError ?? notificationSummary.reason ?? "Discord notification not delivered"
			: null;

		let staleModelsDeleted = 0;
		if (!persistenceDeferredReason) {
			await upsertCurrentModels(upsertRows);
			await markPendingModelRemovals(pendingRemovalRows);
			await deleteRemovedModels(deleteRows);
			if (pricingPageSnapshotsToSave.length > 0) {
				await savePricingPageStates(pricingPageSnapshotsToSave);
			}
			if (veniceChangelogStateToSave) {
				await savePricingPageStates([veniceChangelogStateToSave]);
			}
			if (shouldPrune) {
				staleModelsDeleted = await pruneOldRows(staleCutoff);
				if (shouldPruneRunsDaily(args, startedAt)) {
					await pruneOldRuns(runsCutoff, alertRunsCutoff);
				}
			}
		}

		// Independent of model-change delivery: a provider can fail for hours with nothing else changing.
		let providerHealth: ProviderHealthSummary = { checked: 0, failing: 0, alertsSent: 0 };
		try {
			const outcomes = results.map((result) => toProviderCheckOutcome(result, !persistenceDeferredReason));
			const weekly = shouldNotify && args.trigger === "scheduled" && providers.length === PROVIDERS.length &&
				weeklySlot(args.scheduledAtIso);
			providerHealth = await runProviderHealthCheck({
				weeklyReport: weekly ? weeklyCoverage(outcomes, discoveredModelIdsByProvider, weeklyConfigured,
					await activeRouteProviders().catch(() => null)) : undefined,
				runId,
				source: args.source,
				deliveredTexts: deliveredHealthTexts,
				outcomes,
				notify: shouldNotify,
				coversAllProviders: providers.length === PROVIDERS.length,
				previousById: previousProviderStatuses ?? undefined,
			});
		} catch (error) {
			providerHealth.error = error instanceof Error ? error.message : String(error);
			// Batches delivered before the failure were already acknowledged and will not repeat; keep their text.
			providerHealth.alertText = joinDeliveredHealthTexts(deliveredHealthTexts);
			console.error("[model-discovery] Provider health check failed:", providerHealth.error);
		}

		const finishedAt = new Date();
		const summary: DiscoveryRunSummary = {
			runId,
			trigger: args.trigger,
			source: args.source,
			discoveryConcurrency,
			startedAt: startedAt.toISOString(),
			finishedAt: finishedAt.toISOString(),
			providersTotal: providers.length,
			providersSuccess: results.filter((result) => result.status === "success").length,
			providersSkipped: results.filter((result) => result.status === "skipped").length,
			providersError: results.filter((result) => result.status === "error").length,
			changesDetected: changes.length,
			staleModelsDeleted,
			seenModels: {
				written: persistenceDeferredReason ? 0 : upsertRows.length,
				unchanged: unchangedSeenModels,
				unchangedProviders: results.filter((result) => result.status === "success" && result.unchangedPayload).length,
			},
			oldAdditionsIgnored,
			results,
			changes,
			statePersisted: !persistenceDeferredReason,
			persistenceDeferredReason,
			pricingMonitor,
			providerApiPricingMonitor,
			pricingTableMonitor,
			veniceChangelogMonitor,
			configuredModelCoverageMonitor,
			reviewQueue,
			publicModelAnnouncements,
			providerHealth,
			notificationFingerprint,
			alertText,
		};

		const status: RunStatus =
			summary.providersError > 0 ||
			notificationError ||
			Boolean(summary.persistenceDeferredReason) ||
			Boolean(summary.pricingMonitor.error) ||
			Boolean(summary.providerApiPricingMonitor.error) ||
			Boolean(summary.pricingTableMonitor.error) ||
			summary.pricingTableMonitor.errors.length > 0 ||
			Boolean(summary.veniceChangelogMonitor.error) ||
			Boolean(summary.configuredModelCoverageMonitor.error) ||
			Boolean(summary.reviewQueue.error) ||
			Boolean(summary.publicModelAnnouncements.error) ||
			Boolean(summary.providerHealth.error)
				? "completed_with_errors"
				: "completed";
		await updateRunFinish(summary, status, { notificationError });
		return summary;
	} catch (error) {
		const finishedAtIso = new Date().toISOString();
		const reason = error instanceof Error ? error.message : String(error);
		const failedSummary: DiscoveryRunSummary = {
			runId,
			trigger: args.trigger,
			source: args.source,
			discoveryConcurrency,
			startedAt: startedAt.toISOString(),
			finishedAt: finishedAtIso,
			providersTotal: providers.length,
			providersSuccess: 0,
			providersSkipped: 0,
			providersError: 0,
			changesDetected: 0,
			staleModelsDeleted: 0,
			seenModels: { written: 0, unchanged: 0, unchangedProviders: 0 },
			oldAdditionsIgnored: 0,
			results: [],
			changes: [],
			statePersisted: false,
			persistenceDeferredReason: null,
			pricingMonitor: {
				enabled: pricingEnabled,
				executed: false,
				baselineInitialized: false,
				cursorUpdatedAt: null,
				updatesDetected: 0,
				providersChanged: 0,
				providerChanges: [],
			},
			providerApiPricingMonitor: {
				enabled: true,
				executed: false,
				baselineInitialized: false,
				modelsWithPricing: 0,
				providersWithoutPricing: [],
				updatesDetected: 0,
				providersChanged: 0,
				providerChanges: [],
			},
			pricingTableMonitor: {
				enabled: pricingPageExecuted,
				executed: false,
				baselineInitialized: false,
				sourcesChecked: 0,
				updatesDetected: 0,
				providerChanges: [],
				sources: [],
				errors: [],
			},
			veniceChangelogMonitor: emptyVeniceChangelogSummary(pricingPageExecuted),
			configuredModelCoverageMonitor: {
				enabled: true,
				executed: false,
				providersChecked: 0,
				updatesDetected: 0,
				providersChanged: 0,
				providerChanges: [],
				fingerprint: null,
			},
			reviewQueue: { itemsDetected: 0, error: reason },
			publicModelAnnouncements: {
				enabled: false,
				executed: false,
				baselineInitialized: false,
				detected: 0,
				notified: 0,
				skipped: 0,
				pending: 0,
				error: reason,
			},
			providerHealth: { checked: 0, failing: 0, alertsSent: 0, alertText: joinDeliveredHealthTexts(deliveredHealthTexts) },
			notificationFingerprint: deliveredNotificationFingerprint,
			alertText,
		};
		try {
			await updateRunFinish(failedSummary, "failed", { error: reason });
		} catch (updateError) {
			console.error("[model-discovery] Failed to persist failed run status:", updateError);
		}
		throw error;
	}
}
