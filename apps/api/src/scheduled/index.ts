import { createJobObserver } from "@/observability/jobs";
// src/scheduled/index.ts
// Purpose: Scheduled event handlers.
// Why: Keep cron logic out of the main app routing entrypoint.
// How: Runs the Cloudflare model discovery sweep on its configured cadence.

import type { GatewayBindings } from "@/runtime/env";
import { clearRuntime, configureRuntime, getSupabaseAdmin } from "@/runtime/env";
import { readProviderSecret } from "@/runtime/provider-key-bundle";
import {
	DEFAULT_MODEL_DISCOVERY_SHARD_SIZE,
	DEFAULT_MODEL_DISCOVERY_CONCURRENCY,
	getModelDiscoveryShardCount,
	normalizeModelDiscoveryConcurrency,
	normalizeModelDiscoveryShardSize,
	runModelDiscoveryJob,
} from "@/pipeline/model-discovery";
import { runPublicModelAnnouncementCheck } from "@/pipeline/model-discovery/public-model-catalog-announcements";
import { readPublicAnnouncementGate, recordPublicAnnouncementCheck } from "@/pipeline/model-discovery/public-model-announcement-gate";
import { runExternalCatalogueSync } from "@/pipeline/external-catalogue-sync";
import { runAsyncWebhookRetriesJob } from "@/core/async-notifications";
import { runBatchReconciliationJob } from "@/pipeline/batch-reconciliation";
import { drainEmailOutbox } from "@/pipeline/notifications/email-outbox";
import { runPaymentMethodExpiryNotificationJob } from "@/pipeline/notifications/billing-alerts";
import { enqueueFeedbackRequestEmails } from "@/pipeline/notifications/feedback-request";
import { hasLowBalanceEmailActivity, runLowBalanceEmailSweep } from "@/pipeline/notifications/low-balance";
import { hasMobilePushActivity, runMobilePushJob } from "@/pipeline/notifications/mobile-push";
import { hasMobilePushDigestActivity, runMobilePushDigestJob } from "@/pipeline/notifications/mobile-push-digest";
import { runDepartmentBudgetAlertSweep, runSpendGuardrailAlertSweep, runSpendLimitWarningSweep } from "@/pipeline/notifications/spend-limit-alerts";
import { hasSpendRuleSweepActivity, publishSweepSpendBlockEntries, runSpendRulesSweep } from "@/pipeline/notifications/spend-rules";
import { hasSpendReportActivity, runSpendReportsQueue } from "@/pipeline/notifications/spend-reports";
import { reconcileSpendBlockEntries } from "@core/spend-blocks";
import { enqueueModelDeprecationNotifications, runNotificationDeliveryJob } from "@/pipeline/notifications/notification-delivery";
import { runVideoReconciliationJob } from "@/pipeline/video-reconciliation";
import { reconcileThreeD } from "@core/three-d-jobs";
import { runResponseReconciliationJob } from "@/pipeline/response-reconciliation";
import { runGatewayIoRetentionBillingJob } from "@/pipeline/audit/io-retention-billing";
import { runBatchProviderWebhookReplayJob } from "@/routes/internal/batch-webhooks.helpers";
import { runRealtimeSessionReconciliationJob } from "@core/realtime-sessions";
import { runDataContributionClassifierJob } from "@/pipeline/classification/classifier-worker";
import { pruneExpiredDataContributions } from "@/pipeline/classification/data-contribution";
import { drainGatewayOtlpOutbox, pruneBroadcastDeliveryHourly, pruneBroadcastEventReceipts, pruneGatewayOtlpOutbox } from "@/observability/otlp-export";
import { pruneBroadcastSpill } from "@/observability/broadcast-event";
import { runAccountDeletionPurgeJob } from "@/pipeline/privacy/account-deletion";
import { pruneExpiredGatewayIoLogs } from "@/pipeline/audit/io-retention-expiry";
import { publishCatalogueRevision } from "@core/catalogue-revision";
import { drainWorkspacePublications } from "./workspace-publications";
import { backfillRoutingArchives, pruneDeletedRoutingArchives } from "@/pipeline/audit/routing-archive-backfill";
import { publishCustomerRateLimitTiers } from "@core/customer-rate-limit-tiers";
import { reconcileRateLimitPlans } from "@core/rate-limit-policies";

const MODEL_DISCOVERY_TICKS_PER_DAY = Array.from({ length: 24 }, (_value, hour) =>
	60 / getModelDiscoveryStepMinutesUtc(hour),
).reduce((total, ticks) => total + ticks, 0);

function serializeError(error: unknown): Record<string, unknown> {
	if (error instanceof Error) {
		return {
			name: error.name,
			message: error.message,
			stack: error.stack,
			cause:
				error.cause instanceof Error
					? serializeError(error.cause)
					: error.cause ?? undefined,
		};
	}

	if (typeof error === "object" && error !== null) {
		return {
			value: error,
		};
	}

	return {
		value: error,
	};
}

function toBool(value: string | undefined, fallback = false): boolean {
	if (value === undefined) return fallback;
	const normalized = value.trim().toLowerCase();
	if (!normalized) return fallback;
	return ["1", "true", "yes", "on"].includes(normalized);
}

function toInt(value: string | undefined, fallback: number): number {
	if (value === undefined || value.trim() === "") return fallback;
	const parsed = Number(value ?? "");
	if (!Number.isFinite(parsed)) return fallback;
	return Math.max(1, Math.floor(parsed));
}

function toNonNegativeInt(value: string | undefined, fallback: number): number {
	if (value === undefined || value.trim() === "") return fallback;
	const parsed = Number(value ?? "");
	if (!Number.isFinite(parsed)) return fallback;
	return Math.max(0, Math.floor(parsed));
}

function toZeroBasedInt(value: string | undefined, fallback: number): number {
	if (value === undefined || value.trim() === "") return fallback;
	const parsed = Number(value ?? "");
	if (!Number.isFinite(parsed)) return fallback;
	return Math.max(0, Math.floor(parsed));
}

function getScheduledMinuteUtc(event: ScheduledController): number {
	return new Date(event.scheduledTime).getUTCMinutes();
}

function getModelDiscoveryStepMinutesUtc(hour: number): number {
	if (hour >= 15 && hour < 18) {
		return 3;
	}

	if (hour >= 10 && hour < 12) {
		return 5;
	}

	return 15;
}

function isCoreJobsTick(event: ScheduledController): boolean {
	return getScheduledMinuteUtc(event) % 5 === 0;
}

function isQuarterHourTick(event: ScheduledController): boolean {
	return getScheduledMinuteUtc(event) % 15 === 0;
}

function isModelDiscoveryTick(event: ScheduledController): boolean {
	const scheduledAt = new Date(event.scheduledTime);
	const hour = scheduledAt.getUTCHours();
	const minute = scheduledAt.getUTCMinutes();
	return minute % getModelDiscoveryStepMinutesUtc(hour) === 0;
}

function isDailyRetentionBillingTick(event: ScheduledController): boolean {
	const scheduledAt = new Date(event.scheduledTime);
	return scheduledAt.getUTCHours() === 0 && scheduledAt.getUTCMinutes() === 10;
}

// Once a day, away from the top of the hour when most other daily jobs start.
function isDailyExternalCatalogueSyncTick(event: ScheduledController): boolean {
	const scheduledAt = new Date(event.scheduledTime);
	return scheduledAt.getUTCHours() === 5 && scheduledAt.getUTCMinutes() === 23;
}

function isDailyPaymentMethodExpiryTick(event: ScheduledController): boolean {
	const scheduledAt = new Date(event.scheduledTime);
	return scheduledAt.getUTCHours() === 0 && scheduledAt.getUTCMinutes() === 20;
}

// A personal email, so queue it mid-morning UK time rather than at midnight.
function isDailyFeedbackRequestTick(event: ScheduledController): boolean {
	const scheduledAt = new Date(event.scheduledTime);
	return scheduledAt.getUTCHours() === 10 && scheduledAt.getUTCMinutes() === 5;
}

function getModelDiscoveryExecutionIndex(event: ScheduledController): number {
	const scheduledAt = new Date(event.scheduledTime);
	const hour = scheduledAt.getUTCHours();
	const minute = scheduledAt.getUTCMinutes();
	const dayNumber = Math.floor(event.scheduledTime / (24 * 60 * 60 * 1000));

	let ticksBeforeHour = 0;
	for (let currentHour = 0; currentHour < hour; currentHour += 1) {
		ticksBeforeHour += 60 / getModelDiscoveryStepMinutesUtc(currentHour);
	}

	return (
		dayNumber * MODEL_DISCOVERY_TICKS_PER_DAY +
		ticksBeforeHour +
		Math.floor(minute / getModelDiscoveryStepMinutesUtc(hour))
	);
}

async function handleModelDiscoveryScheduledEvent(event: ScheduledController, env: GatewayBindings): Promise<void> {
	if (!toBool(env.MODEL_DISCOVERY_ENABLED, true)) {
		return;
	}

	const shardingEnabled = toBool(env.MODEL_DISCOVERY_SHARDING_ENABLED, true);
	const shardSize = normalizeModelDiscoveryShardSize(
		toInt(env.MODEL_DISCOVERY_SHARD_SIZE, DEFAULT_MODEL_DISCOVERY_SHARD_SIZE),
	);
	const shardCount = shardingEnabled ? getModelDiscoveryShardCount(shardSize) : 1;
	const executionIndex = getModelDiscoveryExecutionIndex(event);
	const shardIndex = executionIndex % shardCount;
	const concurrency = normalizeModelDiscoveryConcurrency(
		toInt(env.MODEL_DISCOVERY_CONCURRENCY, DEFAULT_MODEL_DISCOVERY_CONCURRENCY),
	);

	configureRuntime(env);
	try {
		await runModelDiscoveryJob({
			trigger: "scheduled",
			source: shardingEnabled
				? `cloudflare_cron:shard-${shardIndex + 1}-of-${shardCount}`
				: "cloudflare_cron:all-providers",
			scheduledAtIso: new Date(event.scheduledTime).toISOString(),
			shardIndex,
			shardCount,
			concurrency,
			notify: true,
			prune: shardIndex === 0,
		});
	} finally {
		clearRuntime();
	}
}

async function handlePublicModelAnnouncementsScheduledEvent(env: GatewayBindings): Promise<void> {
	configureRuntime(env);
	try {
		const gate = await readPublicAnnouncementGate();
		if (gate.skip) return;
		const runId = crypto.randomUUID();
		let runCreated = false;
		let runStart: Promise<void> | null = null;
		const ensureRun = () => {
			runStart ??= (async () => {
				const { error } = await getSupabaseAdmin().from("model_discovery_runs").insert({
					id: runId,
					trigger: "scheduled",
					source: "public_model_announcements",
					status: "running",
					started_at: new Date().toISOString(),
				});
				if (error) throw new Error(error.message || "Failed to insert public model announcement run");
				runCreated = true;
			})();
			return runStart;
		};
		const summary = await runPublicModelAnnouncementCheck({
			runId,
			notify: true,
			ensureRun,
		});
		if (runCreated) {
			const { error } = await getSupabaseAdmin()
				.from("model_discovery_runs")
				.update({
					status: summary.error ? "completed_with_errors" : "completed",
					finished_at: new Date().toISOString(),
					changes_count: summary.detected,
					summary: { publicModelAnnouncements: summary },
					error: summary.error ?? null,
				})
				.eq("id", runId);
			if (error) throw new Error(error.message || "Failed to finish public model announcement run");
		}
		// Pending announcements are retried every tick; without a webhook they cannot go out, so wait for the hourly check.
		await recordPublicAnnouncementCheck(gate.revision, !summary.error && (summary.pending === 0 || !summary.enabled));
		if (summary.error) {
			console.error("public_model_announcement_check_failed", summary.error);
		} else if (summary.detected > 0 || summary.notified > 0 || summary.pending > 0) {
			console.log("public_model_announcement_check_completed", summary);
		}
	} finally {
		clearRuntime();
	}
}

async function handleVideoReconciliationScheduledEvent(event: ScheduledController, env: GatewayBindings): Promise<void> {
	if (!toBool(env.VIDEO_RECONCILIATION_ENABLED, true)) {
		return;
	}

	const limit = toInt(env.VIDEO_RECONCILIATION_LIMIT, 1000);
	const concurrency = toInt(env.VIDEO_RECONCILIATION_CONCURRENCY, 24);
	const leaseSeconds = toInt(env.VIDEO_RECONCILIATION_LEASE_SECONDS, 180);
	const shardCount = toInt(env.VIDEO_RECONCILIATION_SHARD_COUNT, 1);
	const shardIndex = Math.min(shardCount - 1, toZeroBasedInt(env.VIDEO_RECONCILIATION_SHARD_INDEX, 0));
	configureRuntime(env);
	try {
		const summary = await runVideoReconciliationJob({
			limit,
			concurrency,
			leaseSeconds,
			shardCount,
			shardIndex,
			workerId: `scheduled:video:${event.scheduledTime}:shard-${shardIndex}-of-${shardCount}`,
		});
		console.log("video_reconciliation_completed", summary);
	} finally {
		clearRuntime();
	}
}

async function handleBatchReconciliationScheduledEvent(event: ScheduledController, env: GatewayBindings): Promise<void> {
	if (!toBool(env.BATCH_RECONCILIATION_ENABLED, true)) {
		return;
	}

	const limit = toInt(env.BATCH_RECONCILIATION_LIMIT, 500);
	const concurrency = toInt(env.BATCH_RECONCILIATION_CONCURRENCY, 12);
	const leaseSeconds = toInt(env.BATCH_RECONCILIATION_LEASE_SECONDS, 300);
	const shardCount = toInt(env.BATCH_RECONCILIATION_SHARD_COUNT, 1);
	const shardIndex = Math.min(shardCount - 1, toZeroBasedInt(env.BATCH_RECONCILIATION_SHARD_INDEX, 0));
	configureRuntime(env);
	try {
		const summary = await runBatchReconciliationJob({
			limit,
			concurrency,
			leaseSeconds,
			shardCount,
			shardIndex,
			workerId: `scheduled:batch:${event.scheduledTime}:shard-${shardIndex}-of-${shardCount}`,
		});
		console.log("batch_reconciliation_completed", summary);
	} finally {
		clearRuntime();
	}
}

async function handleResponseReconciliationScheduledEvent(event: ScheduledController, env: GatewayBindings): Promise<void> {
	if (!toBool(env.RESPONSE_RECONCILIATION_ENABLED, true)) {
		return;
	}

	const limit = toInt(env.RESPONSE_RECONCILIATION_LIMIT, 200);
	const concurrency = toInt(env.RESPONSE_RECONCILIATION_CONCURRENCY, 8);
	const leaseSeconds = toInt(env.RESPONSE_RECONCILIATION_LEASE_SECONDS, 120);
	configureRuntime(env);
	try {
		const summary = await runResponseReconciliationJob({
			limit,
			concurrency,
			leaseSeconds,
			workerId: `scheduled:response:${event.scheduledTime}`,
		});
		if (summary.jobsScanned > 0) console.log("response_reconciliation_completed", summary);
	} finally {
		clearRuntime();
	}
}

async function handleRealtimeSessionReconciliationScheduledEvent(_event: ScheduledController, env: GatewayBindings): Promise<void> {
	if (!toBool(env.REALTIME_SESSION_RECONCILIATION_ENABLED, true)) {
		return;
	}

	const limit = toInt(env.REALTIME_SESSION_RECONCILIATION_LIMIT, 100);
	configureRuntime(env);
	try {
		const summary = await runRealtimeSessionReconciliationJob({
			limit,
			relay: env.REALTIME_RELAY,
		});
		if (summary.sessionsBillingUnresolved > 0) {
			console.error("realtime_billing_unresolved_alert", summary);
		} else if (summary.sessionsExpired > 0 || summary.sessionsErrored > 0) {
			console.log("realtime_session_reconciliation_completed", summary);
		}
	} finally {
		clearRuntime();
	}
}

async function handleAsyncWebhookRetriesScheduledEvent(_event: ScheduledController, env: GatewayBindings): Promise<void> {
	if (!toBool(env.ASYNC_WEBHOOK_RETRIES_ENABLED, true)) {
		return;
	}

	const limitPerKind = toInt(env.ASYNC_WEBHOOK_RETRIES_LIMIT_PER_KIND, 200);
	const maxDeliveries = toInt(env.ASYNC_WEBHOOK_RETRIES_MAX_DELIVERIES, 100);
	configureRuntime(env);
	try {
		const summary = await runAsyncWebhookRetriesJob({ limitPerKind, maxDeliveries });
		if (summary.deliveriesRetried > 0 || summary.deliveriesFailedPermanently > 0) {
			console.log("async_webhook_retries_completed", summary);
		}
	} finally {
		clearRuntime();
	}
}

async function handleBatchProviderWebhookReplayScheduledEvent(_event: ScheduledController, env: GatewayBindings): Promise<void> {
	if (!toBool(env.BATCH_PROVIDER_WEBHOOK_REPLAY_ENABLED, true)) return;
	const limit = env.BATCH_PROVIDER_WEBHOOK_REPLAY_LIMIT === undefined
		? 100
		: toInt(env.BATCH_PROVIDER_WEBHOOK_REPLAY_LIMIT, 100);
	configureRuntime(env);
	try {
		const summary = await runBatchProviderWebhookReplayJob({ limit });
		if (summary.eventsProcessed > 0 || summary.eventsFailed > 0) {
			console.log("batch_provider_webhook_replay_completed", summary);
		}
	} finally {
		clearRuntime();
	}
}

async function handleEmailOutboxScheduledEvent(_event: ScheduledController, env: GatewayBindings): Promise<void> {
	if (!toBool(env.EMAIL_OUTBOX_DRAIN_ENABLED, true)) {
		return;
	}
	if (!env.RESEND_API_KEY?.trim()) {
		return;
	}

	const limit = toInt(env.EMAIL_OUTBOX_DRAIN_LIMIT, 25);
	configureRuntime(env);
	try {
		const summary = await drainEmailOutbox(limit);
		if (summary.processed > 0 || summary.failed > 0) {
			console.log("email_outbox_drain_completed", summary);
		}
	} finally {
		clearRuntime();
	}
}

async function handleFeedbackRequestScheduledEvent(env: GatewayBindings): Promise<void> {
	// Strictly opt-in: nothing is queued unless explicitly enabled with a real sender.
	if (env.FEEDBACK_REQUEST_EMAILS_ENABLED !== "true") return;
	if (!env.FEEDBACK_REQUEST_FROM_EMAIL?.trim() || !env.RESEND_API_KEY?.trim()) return;
	configureRuntime(env);
	try {
		const queued = await enqueueFeedbackRequestEmails();
		console.log("feedback_request_emails_queued", { queued });
	} finally {
		clearRuntime();
	}
}

async function handleMobilePushScheduledEvent(env: GatewayBindings): Promise<void> {
	// Off unless explicitly enabled; EXPO_ACCESS_TOKEN is only needed once Expo push security is on.
	if (env.MOBILE_PUSH_ENABLED !== "true") return;
	configureRuntime(env);
	try {
		// The weekly digest first, so its due pushes are claimed before the catalogue claim looks.
		// It does nothing outside Sunday to Tuesday UTC, and never holds up catalogue pushes.
		try {
			const digest = await runMobilePushDigestJob({ accessToken: env.EXPO_ACCESS_TOKEN });
			if (hasMobilePushDigestActivity(digest)) console.log("mobile_push_digest_completed", digest);
		} catch (error) {
			console.error("mobile_push_digest_failed", serializeError(error));
		}
		const summary = await runMobilePushJob({ accessToken: env.EXPO_ACCESS_TOKEN });
		if (hasMobilePushActivity(summary)) console.log("mobile_push_completed", summary);
	} finally {
		clearRuntime();
	}
}

// Budget warnings are push-only, so they are swept only where mobile push runs.
async function handleSpendLimitSweepScheduledEvent(env: GatewayBindings, jobs: ReturnType<typeof createJobObserver>): Promise<void> {
	if (env.MOBILE_PUSH_ENABLED !== "true") return;
	configureRuntime(env);
	try {
		// Independent sweeps: one failing must not hold back the others' alerts.
		const [spend, departments, guardrails] = await Promise.allSettled([
			jobs.run("spend_limit_warnings", runSpendLimitWarningSweep),
			jobs.run("department_budget_alerts", runDepartmentBudgetAlertSweep),
			jobs.run("spend_guardrail_alerts", runSpendGuardrailAlertSweep),
		]);
		if (spend.status === "fulfilled" && spend.value.warned > 0) console.log("spend_limit_warnings_swept", spend.value);
		if (departments.status === "fulfilled" && departments.value.alerted > 0) console.log("department_budget_alerts_swept", departments.value);
		if (guardrails.status === "fulfilled" && guardrails.value.alerted > 0) console.log("spend_guardrail_alerts_swept", guardrails.value);
		const failed = [spend, departments, guardrails].find((result): result is PromiseRejectedResult => result.status === "rejected");
		if (failed) throw failed.reason;
	} finally {
		clearRuntime();
	}
}

async function handlePaymentMethodExpiryScheduledEvent(env: GatewayBindings): Promise<void> {
	if (!env.STRIPE_SECRET_KEY?.trim()) return;
	configureRuntime(env);
	try {
		const summary = await runPaymentMethodExpiryNotificationJob();
		if (summary.checked > 0 || summary.enqueued > 0 || summary.failed > 0) {
			console.log("payment_method_expiry_notifications_completed", summary);
		}
	} finally {
		clearRuntime();
	}
}

async function handleNotificationDeliveryScheduledEvent(env: GatewayBindings): Promise<void> {
	configureRuntime(env);
	try {
		const summary = await runNotificationDeliveryJob(toInt(env.EMAIL_OUTBOX_DRAIN_LIMIT, 25));
		if (summary.queued > 0 || summary.sent > 0 || summary.failed > 0) console.log("notification_delivery_completed", summary);
	} finally {
		clearRuntime();
	}
}

async function handleModelDeprecationScheduledEvent(event: ScheduledController, env: GatewayBindings): Promise<void> {
	configureRuntime(env);
	try {
		const summary = await enqueueModelDeprecationNotifications(new Date(event.scheduledTime));
		if (summary.enqueued > 0) console.log("model_deprecation_notifications_enqueued", summary);
	} finally {
		clearRuntime();
	}
}

async function handleGatewayIoRetentionBillingScheduledEvent(
	event: ScheduledController,
	env: GatewayBindings,
): Promise<void> {
	if (!toBool(env.GATEWAY_IO_RETENTION_BILLING_ENABLED, false)) {
		return;
	}

	const limit = toInt(env.GATEWAY_IO_RETENTION_BILLING_LIMIT, 100);
	const graceDays = toInt(env.GATEWAY_IO_RETENTION_GRACE_DAYS, 14);
	const pricePerMillionUnitsNanos = toNonNegativeInt(
		env.GATEWAY_IO_RETENTION_PRICE_PER_MILLION_UNITS_NANOS,
		0,
	);
	const pruneLimit = toInt(env.GATEWAY_IO_RETENTION_PRUNE_LIMIT, 250);
	configureRuntime(env);
	try {
		const summary = await runGatewayIoRetentionBillingJob({
			asOf: new Date(event.scheduledTime),
			limit,
			graceDays,
			pricePerMillionUnitsNanos,
			pruneLimit,
		});
		if (
			summary.processed > 0 ||
			summary.charged > 0 ||
			summary.grace > 0 ||
			summary.suspended > 0 ||
			summary.failed > 0
		) {
			console.log("gateway_io_retention_billing_completed", summary);
		}
	} finally {
		clearRuntime();
	}
}

async function handleOAuthCleanupScheduledEvent(env: GatewayBindings): Promise<void> {
	configureRuntime(env);
	try {
		const { error } = await getSupabaseAdmin().rpc("cleanup_expired_oauth_artifacts");
		if (error) throw new Error(error.message || "Failed to clean up expired OAuth artifacts");
		// Approved key requests hold the new key's encrypted secret until the CLI collects it. Runs every
		// 5 minutes, so an uncollected secret is gone within 15 minutes of approval even if nobody polls.
		const wiped = await getSupabaseAdmin().rpc("wipe_expired_api_key_request_secrets");
		if (wiped.error) throw new Error(wiped.error.message || "Failed to wipe expired key request secrets");
	} finally {
		clearRuntime();
	}
}

async function handleV2AnalyticsOutboxScheduledEvent(env: GatewayBindings): Promise<void> {
	if (!toBool(env.V2_ANALYTICS_OUTBOX_ENABLED, true)) return;
	const limit = toInt(env.V2_ANALYTICS_OUTBOX_LIMIT, 250);
	configureRuntime(env);
	try {
		const { data, error } = await getSupabaseAdmin().rpc("process_v2_analytics_outbox", {
			p_limit: limit,
		});
		if (error) throw new Error(error.message || "Failed to process v2 analytics outbox");
		const selected = Number((data as any)?.selected ?? 0);
		if (selected > 0) console.log("v2_analytics_outbox_completed", data);
	} finally {
		clearRuntime();
	}
}

// Rebuilds the trailing hour of per-minute rate limit policy throttle counts.
async function handleRateLimitThrottleRollupScheduledEvent(env: GatewayBindings): Promise<void> {
	if (env.RATE_LIMIT_POLICIES_ENABLED !== "true") return;
	configureRuntime(env);
	try {
		const { data, error } = await getSupabaseAdmin().rpc("refresh_rate_limit_throttle_rollups");
		if (error) throw new Error(error.message || "Failed to refresh rate limit throttle rollups");
		if (Number((data as any)?.rows ?? 0) > 0) console.log("rate_limit_throttle_rollups_refreshed", data);
		// Queue alerts from the fresh rollups; the notification delivery job later in this tick sends them.
		const alerts = await getSupabaseAdmin().rpc("enqueue_rate_limit_throttle_alerts");
		if (alerts.error) throw new Error(alerts.error.message || "Failed to queue rate limit throttle alerts");
		if (Number(alerts.data ?? 0) > 0) console.log("rate_limit_throttle_alerts_queued", { events: Number(alerts.data) });
	} finally {
		clearRuntime();
	}
}

// Spend rule alerts: evaluates rules after the outbox has rebuilt the usage rollups and queues
// spend_alert events for the notification delivery and mobile push jobs later in the tick.
// With SPEND_RULE_BLOCKS_ENABLED, block rules also start blocks, and the gateway's KV entries
// are republished for the workspaces the sweep evaluated or changed.
async function handleSpendRulesScheduledEvent(env: GatewayBindings): Promise<void> {
	if (env.SPEND_RULES_ENABLED !== "true") return;
	const blocks = env.SPEND_RULE_BLOCKS_ENABLED === "true";
	configureRuntime(env);
	try {
		const summary = await runSpendRulesSweep({ blocks });
		const published = blocks ? await publishSweepSpendBlockEntries(summary) : { published: 0, failed: 0 };
		if (hasSpendRuleSweepActivity(summary)) {
			const { events, blocks: changes, publish, ...counts } = summary;
			console.log("spend_rules_swept", {
				...counts,
				events: events.length,
				blocks_started: changes.filter((change) => change.state === "started").length,
				blocks_lifted: changes.filter((change) => change.state === "lifted").length,
				entries_published: published.published,
				entries_failed: published.failed,
			});
		}
	} finally {
		clearRuntime();
	}
}

// Spend reports: queues the daily, weekly and monthly reports that are due (09:00 in each
// workspace's billing time zone) after the spend rule sweep, so the report counts its alerts, and
// before the email outbox drain and routed delivery, which send it in the same tick. Off unless
// SPEND_REPORTS_ENABLED is "true": nothing is queued, so no report email can go out.
async function handleSpendReportsScheduledEvent(env: GatewayBindings): Promise<void> {
	if (env.SPEND_REPORTS_ENABLED !== "true") return;
	configureRuntime(env);
	try {
		const summary = await runSpendReportsQueue();
		if (hasSpendReportActivity(summary)) {
			const { reports, ...counts } = summary;
			console.log("spend_reports_queued", { ...counts, workspaces: reports.map((report) => report.workspaceId) });
		}
	} finally {
		clearRuntime();
	}
}

// Low-balance emails: the sweep that replaced the check after every charged request. It runs on
// every 5-minute tick whatever SPEND_RULES_ENABLED says, because it is the existing email, before
// the email outbox drain and routed delivery so a queued email goes out in the same tick.
async function handleLowBalanceEmailScheduledEvent(env: GatewayBindings): Promise<void> {
	configureRuntime(env);
	try {
		const summary = await runLowBalanceEmailSweep();
		if (hasLowBalanceEmailActivity(summary)) {
			const { emails, ...counts } = summary;
			console.log("low_balance_emails_swept", { ...counts, emails: emails.length });
		}
	} finally {
		clearRuntime();
	}
}

// The raw Worker env holds only real bindings; the key may instead arrive in GATEWAY_PROVIDER_KEYS.
function hasAnthropicKey(env: GatewayBindings): boolean {
	return Boolean(readProviderSecret("ANTHROPIC_API_KEY", env as unknown as Record<string, unknown>)?.trim());
}

// Copies Anthropic's restrictions and bans of workspace user profiles onto the stored rows every
// 15 minutes; Anthropic sends no webhooks for them. Needs the gateway's Anthropic key.
async function handleAnthropicUserProfileEnforcementScheduledEvent(env: GatewayBindings): Promise<void> {
	if (!hasAnthropicKey(env)) return;
	configureRuntime(env);
	try {
		const { syncAnthropicUserProfileEnforcement } = await import("@core/anthropic-user-profiles");
		const summary = await syncAnthropicUserProfileEnforcement();
		if (summary.updated || summary.cleared || summary.unknownProfiles) {
			console.log("anthropic_user_profile_enforcement_synced", summary);
		}
	} finally {
		clearRuntime();
	}
}

// Backfills and repairs the KV entries the gateway enforces spend blocks from.
async function handleSpendBlockReconcileScheduledEvent(env: GatewayBindings): Promise<void> {
	if (env.SPEND_RULES_ENABLED !== "true" || env.SPEND_RULE_BLOCKS_ENABLED !== "true") return;
	configureRuntime(env);
	try {
		const summary = await reconcileSpendBlockEntries();
		if (summary.workspaces > 0) console.log("spend_block_entries_reconciled", summary);
	} finally {
		clearRuntime();
	}
}

async function handleRoutingArchiveScheduledEvent(env: GatewayBindings): Promise<void> {
	if (!env.GATEWAY_ROUTING_ARCHIVE_BACKFILL_CUTOFF) return;
	configureRuntime(env);
	try {
		const result = await backfillRoutingArchives();
		if (result.archived > 0) console.log("routing_archive_backfill_completed", result);
	} finally {
		clearRuntime();
	}
}

async function handleRoutingArchiveDeletionScheduledEvent(env: GatewayBindings): Promise<void> {
	configureRuntime(env);
	try {
		const deleted = await pruneDeletedRoutingArchives();
		if (deleted > 0) console.log("routing_archive_deletion_completed", { deleted });
	} finally {
		clearRuntime();
	}
}

async function handleOtelExportScheduledEvent(env: GatewayBindings): Promise<void> {
	if (!toBool(env.OTEL_EXPORT_ENABLED, true)) return;
	configureRuntime(env);
	try {
		const summary = await drainGatewayOtlpOutbox(toInt(env.OTEL_EXPORT_OUTBOX_LIMIT, 100));
		if (summary.claimed > 0 || summary.failed > 0) console.log("otel_export_outbox_completed", summary);
	} finally {
		clearRuntime();
	}
}

// Queues alerts for failing Broadcast destinations; the notification delivery job
// later in this tick sends them.
async function handleBroadcastDestinationAlertsScheduledEvent(env: GatewayBindings): Promise<void> {
	configureRuntime(env);
	try {
		const { data, error } = await getSupabaseAdmin().rpc("enqueue_broadcast_destination_alerts");
		if (error) throw new Error(error.message || "Failed to queue Broadcast destination alerts");
		if (Number(data ?? 0) > 0) console.log("broadcast_destination_alerts_queued", { events: Number(data) });
	} finally {
		clearRuntime();
	}
}

async function handleOtelExportPruneScheduledEvent(env: GatewayBindings): Promise<void> {
	configureRuntime(env);
	try {
		const deleted = await pruneGatewayOtlpOutbox();
		if (deleted > 0) console.log("otel_export_outbox_pruned", { deleted });
		const bucket = env.GATEWAY_IO_LOGS_BUCKET;
		const spilled = bucket ? await pruneBroadcastSpill(bucket) : 0;
		if (spilled > 0) console.log("broadcast_spill_pruned", { deleted: spilled });
		const receipts = await pruneBroadcastEventReceipts();
		if (receipts > 0) console.log("broadcast_event_receipts_pruned", { deleted: receipts });
		const hourly = await pruneBroadcastDeliveryHourly();
		if (hourly > 0) console.log("broadcast_delivery_hourly_pruned", { deleted: hourly });
	} finally {
		clearRuntime();
	}
}

async function handleDataContributionClassifierScheduledEvent(env: GatewayBindings): Promise<void> {
	if (!toBool(env.DATA_CONTRIBUTION_CLASSIFIER_ENABLED, false)) return;
	configureRuntime(env);
	try {
		const summary = await runDataContributionClassifierJob({
			limit: toInt(env.DATA_CONTRIBUTION_CLASSIFIER_LIMIT, 100),
			concurrency: toInt(env.DATA_CONTRIBUTION_CLASSIFIER_CONCURRENCY, 8),
		});
		if (summary.claimed > 0) console.log("data_contribution_classifier_completed", summary);
	} finally {
		clearRuntime();
	}
}

async function handleDataContributionRetentionScheduledEvent(env: GatewayBindings): Promise<void> {
	configureRuntime(env);
	try {
		const summary = await pruneExpiredDataContributions(
			toInt(env.DATA_CONTRIBUTION_RETENTION_PRUNE_LIMIT, 1000),
		);
		if (summary.deleted > 0 || summary.failed > 0) console.log("data_contribution_retention_completed", summary);
	} finally {
		clearRuntime();
	}
}

async function handleAccountDeletionScheduledEvent(env: GatewayBindings): Promise<void> {
	configureRuntime(env);
	try {
		const summary = await runAccountDeletionPurgeJob();
		if (summary.claimed > 0) console.log("account_deletion_purge_completed", summary);
	} finally {
		clearRuntime();
	}
}

// Gated separately from CUSTOMER_RATE_LIMIT_LADDER_ENABLED so the KV backfill
// can complete (summary.complete) before the gateway starts enforcing tiers.
async function handleCustomerRateLimitTierScheduledEvent(env: GatewayBindings): Promise<void> {
	if (env.CUSTOMER_RATE_LIMIT_TIER_PUBLISHER_ENABLED !== "true") return;
	configureRuntime(env);
	try {
		const summary = await publishCustomerRateLimitTiers({ ladderRaw: env.CUSTOMER_RATE_LIMIT_LADDER });
		console.log("customer_rate_limit_tiers_published", summary);
	} finally {
		clearRuntime();
	}
}

// Backfills and repairs the KV plans the gateway enforces rate limit policies from.
async function handleRateLimitPlanReconcileScheduledEvent(env: GatewayBindings): Promise<void> {
	if (env.RATE_LIMIT_POLICIES_ENABLED !== "true") return;
	configureRuntime(env);
	try {
		const summary = await reconcileRateLimitPlans();
		if (summary.workspaces > 0) console.log("rate_limit_plans_reconciled", summary);
	} finally {
		clearRuntime();
	}
}

async function handleGatewayIoRetentionExpiryScheduledEvent(
	event: ScheduledController,
	env: GatewayBindings,
): Promise<void> {
	configureRuntime(env);
	try {
		const summary = await pruneExpiredGatewayIoLogs({
			asOf: new Date(event.scheduledTime),
			limit: toInt(env.GATEWAY_IO_RETENTION_PRUNE_LIMIT, 250),
		});
		if (summary.deleted > 0 || summary.failed > 0) {
			console.log("gateway_io_retention_expiry_completed", summary);
		}
	} finally {
		clearRuntime();
	}
}

export async function handleScheduledEvent(event: ScheduledController, env: GatewayBindings): Promise<void> {
	const jobs = createJobObserver(env, event.scheduledTime);
	try {
		// Run before maintenance jobs so their duration cannot delay publication.
		// Cached catalogue snapshots revalidate in the background once this
		// revision changes; regional Workers consume the same KV key.
		if (env.GATEWAY_CONTEXT_BUNDLE_ENABLED === "true") {
			configureRuntime(env);
			try {
				const { revision, changed } = await jobs.run("catalogue_revision", () => publishCatalogueRevision());
				if (changed) console.log("catalogue_revision_published", { revision });
			} catch (error) {
				console.error("catalogue_revision_publication_failed", serializeError(error));
			} finally {
				clearRuntime();
			}
		}
		// Leased and idempotent: cached contexts of workspaces changed outside the
		// gateway control routes are invalidated within about a minute.
		configureRuntime(env);
		try {
			const summary = await jobs.run("workspace_publications", () => drainWorkspacePublications());
			if (summary.claimed) console.log("workspace_publications_drained", summary);
		} catch (error) {
			console.error("workspace_publication_drain_failed", serializeError(error));
		} finally {
			clearRuntime();
		}
		// Keep release notices independent from the slower provider discovery sweep.
		try {
			await jobs.run("public_model_announcements", () => handlePublicModelAnnouncementsScheduledEvent(env), true);
		} catch (error) {
			console.error("public_model_announcement_check_scheduled_failed", serializeError(error));
		}
		if (isDailyPaymentMethodExpiryTick(event)) {
			try {
				await jobs.run("payment_method_expiry", () => handlePaymentMethodExpiryScheduledEvent(env), Boolean(env.STRIPE_SECRET_KEY?.trim()));
			} catch (error) {
				console.error("payment_method_expiry_notifications_scheduled_failed", serializeError(error));
			}
			try {
				await jobs.run("model_deprecation", () => handleModelDeprecationScheduledEvent(event, env), true);
			} catch (error) {
				console.error("model_deprecation_notifications_scheduled_failed", serializeError(error));
			}
		}
		if (isDailyFeedbackRequestTick(event)) {
			try {
				await jobs.run("feedback_request", () => handleFeedbackRequestScheduledEvent(env), env.FEEDBACK_REQUEST_EMAILS_ENABLED === "true" && Boolean(env.FEEDBACK_REQUEST_FROM_EMAIL?.trim() && env.RESEND_API_KEY?.trim()));
			} catch (error) {
				console.error("feedback_request_emails_scheduled_failed", serializeError(error));
			}
		}
		if (isDailyRetentionBillingTick(event)) {
			try {
				await jobs.run("gateway_io_retention_billing", () => handleGatewayIoRetentionBillingScheduledEvent(event, env), toBool(env.GATEWAY_IO_RETENTION_BILLING_ENABLED, false));
			} catch (error) {
				console.error("gateway_io_retention_billing_scheduled_failed", serializeError(error));
			}
		}
		try {
			await jobs.run("routing_archive", () => handleRoutingArchiveScheduledEvent(env), Boolean(env.GATEWAY_ROUTING_ARCHIVE_BACKFILL_CUTOFF));
		} catch (error) {
			console.error("routing_archive_backfill_failed", serializeError(error));
		}
		if (isCoreJobsTick(event)) {
			try {
				await jobs.run("routing_archive_deletion", () => handleRoutingArchiveDeletionScheduledEvent(env), true);
			} catch (error) {
				console.error("routing_archive_deletion_failed", serializeError(error));
			}
			try {
				await jobs.run("gateway_io_retention_expiry", () => handleGatewayIoRetentionExpiryScheduledEvent(event, env), true);
			} catch (error) {
				console.error("gateway_io_retention_expiry_scheduled_failed", serializeError(error));
			}
			if (env.ENV === "prod" && env.ACCOUNT_DELETION_PURGE_ENABLED === "true") {
				try {
					await jobs.run("account_deletion", () => handleAccountDeletionScheduledEvent(env), true);
				} catch (error) {
					console.error("account_deletion_scheduled_failed", serializeError(error));
				}
			}
			try {
				await jobs.run("data_contribution_classifier", () => handleDataContributionClassifierScheduledEvent(env), toBool(env.DATA_CONTRIBUTION_CLASSIFIER_ENABLED, false));
			} catch (error) {
				console.error("data_contribution_classifier_scheduled_failed", serializeError(error));
			}
			try {
				await jobs.run("data_contribution_retention", () => handleDataContributionRetentionScheduledEvent(env), true);
			} catch (error) {
				console.error("data_contribution_retention_scheduled_failed", serializeError(error));
			}
			try {
				await jobs.run("v2_analytics_outbox", () => handleV2AnalyticsOutboxScheduledEvent(env), toBool(env.V2_ANALYTICS_OUTBOX_ENABLED, true));
			} catch (error) {
				console.error("v2_analytics_outbox_scheduled_failed", serializeError(error));
			}
			try {
				await jobs.run("rate_limit_throttle_rollup", () => handleRateLimitThrottleRollupScheduledEvent(env), env.RATE_LIMIT_POLICIES_ENABLED === "true");
			} catch (error) {
				console.error("rate_limit_throttle_rollups_scheduled_failed", serializeError(error));
			}
			try {
				await jobs.run("spend_rules", () => handleSpendRulesScheduledEvent(env), env.SPEND_RULES_ENABLED === "true");
			} catch (error) {
				console.error("spend_rules_scheduled_failed", serializeError(error));
			}
			try {
				await jobs.run("spend_reports", () => handleSpendReportsScheduledEvent(env), env.SPEND_REPORTS_ENABLED === "true");
			} catch (error) {
				console.error("spend_reports_scheduled_failed", serializeError(error));
			}
			try {
				await jobs.run("low_balance_email", () => handleLowBalanceEmailScheduledEvent(env), true);
			} catch (error) {
				console.error("low_balance_emails_scheduled_failed", serializeError(error));
			}
			try {
				await jobs.run("oauth_cleanup", () => handleOAuthCleanupScheduledEvent(env), true);
			} catch (error) {
				console.error("oauth_cleanup_scheduled_failed", serializeError(error));
			}
			try {
				await jobs.run("otel_export_prune", () => handleOtelExportPruneScheduledEvent(env), true);
			} catch (error) {
				console.error("otel_export_prune_scheduled_failed", serializeError(error));
			}
			try {
				await jobs.run("broadcast_destination_alerts", () => handleBroadcastDestinationAlertsScheduledEvent(env), true);
			} catch (error) {
				console.error("broadcast_destination_alerts_scheduled_failed", serializeError(error));
			}
			try {
				await jobs.run("email_outbox", () => handleEmailOutboxScheduledEvent(event, env), toBool(env.EMAIL_OUTBOX_DRAIN_ENABLED, true) && Boolean(env.RESEND_API_KEY?.trim()));
			} catch (error) {
				console.error("email_outbox_scheduled_failed", serializeError(error));
			}
			try {
				await jobs.run("notification_delivery", () => handleNotificationDeliveryScheduledEvent(env), true);
			} catch (error) {
				console.error("notification_delivery_scheduled_failed", serializeError(error));
			}
			if (isQuarterHourTick(event)) {
				try {
					await jobs.run("spend_limit_sweep", () => handleSpendLimitSweepScheduledEvent(env, jobs), env.MOBILE_PUSH_ENABLED === "true");
				} catch (error) {
					console.error("spend_limit_sweep_scheduled_failed", serializeError(error));
				}
				try {
					await jobs.run("spend_block_reconcile", () => handleSpendBlockReconcileScheduledEvent(env), env.SPEND_RULES_ENABLED === "true" && env.SPEND_RULE_BLOCKS_ENABLED === "true");
				} catch (error) {
					console.error("spend_block_reconcile_scheduled_failed", serializeError(error));
				}
				try {
					await jobs.run("anthropic_user_profile_enforcement", () => handleAnthropicUserProfileEnforcementScheduledEvent(env), hasAnthropicKey(env));
				} catch (error) {
					console.error("anthropic_user_profile_enforcement_scheduled_failed", serializeError(error));
				}
			}
			try {
				await jobs.run("mobile_push", () => handleMobilePushScheduledEvent(env), env.MOBILE_PUSH_ENABLED === "true");
			} catch (error) {
				console.error("mobile_push_scheduled_failed", serializeError(error));
			}
			try {
				await jobs.run("async_webhook_retries", () => handleAsyncWebhookRetriesScheduledEvent(event, env), toBool(env.ASYNC_WEBHOOK_RETRIES_ENABLED, true));
			} catch (error) {
				console.error("async_webhook_retries_scheduled_failed", serializeError(error));
			}
			try {
				await jobs.run("batch_provider_webhook_replay", () => handleBatchProviderWebhookReplayScheduledEvent(event, env), toBool(env.BATCH_PROVIDER_WEBHOOK_REPLAY_ENABLED, true));
			} catch (error) {
				console.error("batch_provider_webhook_replay_scheduled_failed", serializeError(error));
			}
			try {
				await jobs.run("video_reconciliation", () => handleVideoReconciliationScheduledEvent(event, env), toBool(env.VIDEO_RECONCILIATION_ENABLED, true));
			} catch (error) {
				console.error("video_reconciliation_scheduled_failed", serializeError(error));
			}
			try {
				await jobs.run("batch_reconciliation", () => handleBatchReconciliationScheduledEvent(event, env), toBool(env.BATCH_RECONCILIATION_ENABLED, true));
			} catch (error) {
				console.error("batch_reconciliation_scheduled_failed", serializeError(error));
			}
			try {
				await jobs.run("three_d_reconciliation", async () => {
					configureRuntime(env);
					try { await reconcileThreeD(); } finally { clearRuntime(); }
				}, Boolean(env.OPENROUTER_API_KEY));
			} catch (error) {
				console.error("three_d_reconciliation_failed", serializeError(error));
			}
			try {
				await jobs.run("response_reconciliation", () => handleResponseReconciliationScheduledEvent(event, env), toBool(env.RESPONSE_RECONCILIATION_ENABLED, true));
			} catch (error) {
				console.error("response_reconciliation_scheduled_failed", serializeError(error));
			}
			try {
				await jobs.run("realtime_session_reconciliation", () => handleRealtimeSessionReconciliationScheduledEvent(event, env), toBool(env.REALTIME_SESSION_RECONCILIATION_ENABLED, true));
			} catch (error) {
				console.error("realtime_session_reconciliation_scheduled_failed", serializeError(error));
			}
			try {
				await jobs.run("customer_rate_limit_tier", () => handleCustomerRateLimitTierScheduledEvent(env), env.CUSTOMER_RATE_LIMIT_TIER_PUBLISHER_ENABLED === "true");
			} catch (error) {
				console.error("customer_rate_limit_tiers_scheduled_failed", serializeError(error));
			}
			try {
				await jobs.run("rate_limit_plan_reconcile", () => handleRateLimitPlanReconcileScheduledEvent(env), env.RATE_LIMIT_POLICIES_ENABLED === "true");
			} catch (error) {
				console.error("rate_limit_plans_reconcile_scheduled_failed", serializeError(error));
			}
		}
		if (isDailyExternalCatalogueSyncTick(event)) {
			configureRuntime(env);
			try {
				await jobs.run("external_catalogue_sync", () => runExternalCatalogueSync(), toBool(env.MODEL_DISCOVERY_ENABLED, true));
			} catch (error) {
				console.error("external_catalogue_sync_scheduled_failed", serializeError(error));
			} finally {
				clearRuntime();
			}
		}
		if (isModelDiscoveryTick(event)) {
			try {
				await jobs.run("model_discovery", () => handleModelDiscoveryScheduledEvent(event, env), toBool(env.MODEL_DISCOVERY_ENABLED, true));
			} catch (error) {
				console.error("model_discovery_scheduled_failed", serializeError(error));
			}
		}
		try {
			await jobs.run("otel_export", () => handleOtelExportScheduledEvent(env), toBool(env.OTEL_EXPORT_ENABLED, true));
		} catch (error) {
			console.error("otel_export_scheduled_failed", serializeError(error));
		}
	} finally {
		await jobs.flush();
	}
}
