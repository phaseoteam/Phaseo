import { beforeEach, describe, expect, it, vi } from "vitest";

const clearRuntimeMock = vi.fn();
const configureRuntimeMock = vi.fn();
const runAsyncWebhookRetriesJobMock = vi.fn();
const runBatchReconciliationJobMock = vi.fn();
const runBatchProviderWebhookReplayJobMock = vi.fn();
const runVideoReconciliationJobMock = vi.fn();
const drainEmailOutboxMock = vi.fn();
const runModelDiscoveryJobMock = vi.fn();
const publicAnnouncementCheckMock = vi.fn();
const readPublicAnnouncementGateMock = vi.fn(async () => ({ skip: false, revision: "1" }));
const recordPublicAnnouncementCheckMock = vi.fn(async () => {});
const runRecordInsertMock = vi.fn();
const runRecordUpdateMock = vi.fn();
const oauthCleanupRpcMock = vi.fn();
const runGatewayIoRetentionBillingJobMock = vi.fn();
const pruneExpiredDataContributionsMock = vi.fn();
const runPaymentMethodExpiryNotificationJobMock = vi.fn();
const enqueueFeedbackRequestEmailsMock = vi.fn(async () => 0);
const runMobilePushJobMock = vi.fn();
const runMobilePushDigestJobMock = vi.fn();
const runSpendLimitWarningSweepMock = vi.fn();
const runSpendRulesSweepMock = vi.fn();
const runDepartmentBudgetAlertSweepMock = vi.fn();
const runSpendGuardrailAlertSweepMock = vi.fn();
const runSpendReportsQueueMock = vi.fn();
const runKeySpikeSweepMock = vi.fn();
const runLowBalanceEmailSweepMock = vi.fn();
const publishSweepSpendBlockEntriesMock = vi.fn();
const reconcileSpendBlockEntriesMock = vi.fn();
const runNotificationDeliveryJobMock = vi.fn();
const enqueueModelDeprecationNotificationsMock = vi.fn();
const runAccountDeletionPurgeJobMock = vi.fn();
const pruneExpiredGatewayIoLogsMock = vi.fn();
const publishCatalogueRevisionMock = vi.fn();
const drainWorkspacePublicationsMock = vi.fn(async () => ({ claimed: 0, completed: 0, failed: 0 }));
vi.mock("./workspace-publications", () => ({
	drainWorkspacePublications: () => drainWorkspacePublicationsMock(),
}));
const publishCustomerRateLimitTiersMock = vi.fn();
vi.mock("@core/customer-rate-limit-tiers", () => ({
	publishCustomerRateLimitTiers: (...args: unknown[]) => publishCustomerRateLimitTiersMock(...args),
}));
vi.mock("@core/catalogue-revision", () => ({
	publishCatalogueRevision: (...args: unknown[]) => publishCatalogueRevisionMock(...args),
}));

vi.mock("@/runtime/env", () => ({
	clearRuntime: (...args: unknown[]) => clearRuntimeMock(...args),
	configureRuntime: (...args: unknown[]) => configureRuntimeMock(...args),
	getSupabaseAdmin: () => ({
		rpc: (...args: unknown[]) => oauthCleanupRpcMock(...args),
		from: () => ({
			insert: (...args: unknown[]) => runRecordInsertMock(...args),
			update: (...args: unknown[]) => {
				runRecordUpdateMock(...args);
				return { eq: async () => ({ error: null }) };
			},
		}),
	}),
}));

vi.mock("@/pipeline/model-discovery/public-model-catalog-announcements", () => ({
	runPublicModelAnnouncementCheck: (...args: unknown[]) => publicAnnouncementCheckMock(...args),
}));

vi.mock("@/pipeline/model-discovery/public-model-announcement-gate", () => ({
	readPublicAnnouncementGate: (...args: unknown[]) => readPublicAnnouncementGateMock(...(args as [])),
	recordPublicAnnouncementCheck: (...args: unknown[]) => recordPublicAnnouncementCheckMock(...(args as [])),
}));

vi.mock("@/core/async-notifications", () => ({
	runAsyncWebhookRetriesJob: (...args: unknown[]) => runAsyncWebhookRetriesJobMock(...args),
}));

vi.mock("@/pipeline/batch-reconciliation", () => ({
	runBatchReconciliationJob: (...args: unknown[]) => runBatchReconciliationJobMock(...args),
}));

vi.mock("@/routes/internal/batch-webhooks.helpers", () => ({
	runBatchProviderWebhookReplayJob: (...args: unknown[]) => runBatchProviderWebhookReplayJobMock(...args),
}));

vi.mock("@/pipeline/video-reconciliation", () => ({
	runVideoReconciliationJob: (...args: unknown[]) => runVideoReconciliationJobMock(...args),
}));

vi.mock("@/pipeline/notifications/email-outbox", () => ({
	drainEmailOutbox: (...args: unknown[]) => drainEmailOutboxMock(...args),
}));

vi.mock("@/pipeline/notifications/billing-alerts", () => ({
	runPaymentMethodExpiryNotificationJob: (...args: unknown[]) =>
		runPaymentMethodExpiryNotificationJobMock(...args),
}));

vi.mock("@/pipeline/notifications/feedback-request", () => ({
	enqueueFeedbackRequestEmails: () => enqueueFeedbackRequestEmailsMock(),
}));

vi.mock("@/pipeline/notifications/mobile-push", () => ({
	runMobilePushJob: (...args: unknown[]) => runMobilePushJobMock(...args),
	hasMobilePushActivity: (summary: Record<string, unknown>) => Object.values(summary).some((value) => Number(value) > 0),
}));

vi.mock("@/pipeline/notifications/mobile-push-digest", () => ({
	runMobilePushDigestJob: (...args: unknown[]) => runMobilePushDigestJobMock(...args),
	hasMobilePushDigestActivity: (summary: Record<string, unknown> | undefined) => Object.values(summary ?? {}).some((value) => Number(value) > 0),
}));

vi.mock("@/pipeline/notifications/spend-limit-alerts", () => ({
	runSpendLimitWarningSweep: (...args: unknown[]) => runSpendLimitWarningSweepMock(...args),
	runDepartmentBudgetAlertSweep: (...args: unknown[]) => runDepartmentBudgetAlertSweepMock(...args),
	runSpendGuardrailAlertSweep: (...args: unknown[]) => runSpendGuardrailAlertSweepMock(...args),
}));

vi.mock("@/pipeline/notifications/spend-rules", () => ({
	runSpendRulesSweep: (...args: unknown[]) => runSpendRulesSweepMock(...args),
	hasSpendRuleSweepActivity: (summary: Record<string, unknown>) => Object.entries(summary).some(([key, value]) => key !== "events" && key !== "publish" && (value === true || Number(value) > 0 || (Array.isArray(value) && value.length > 0))),
	publishSweepSpendBlockEntries: (...args: unknown[]) => publishSweepSpendBlockEntriesMock(...args),
}));

vi.mock("@/pipeline/notifications/spend-reports", () => ({
	runSpendReportsQueue: (...args: unknown[]) => runSpendReportsQueueMock(...args),
	hasSpendReportActivity: (summary: Record<string, unknown>) => Number(summary.due) > 0 || Number(summary.queued) > 0 || summary.skippedLocked === true,
}));

vi.mock("@/pipeline/notifications/key-spikes", () => ({
	runKeySpikeSweep: (...args: unknown[]) => runKeySpikeSweepMock(...args),
}));

vi.mock("@/pipeline/notifications/low-balance", () => ({
	runLowBalanceEmailSweep: (...args: unknown[]) => runLowBalanceEmailSweepMock(...args),
	hasLowBalanceEmailActivity: (summary: Record<string, unknown>) => Number(summary.emailed) > 0 || Number(summary.dropped) > 0,
}));

vi.mock("@core/spend-blocks", () => ({
	reconcileSpendBlockEntries: (...args: unknown[]) => reconcileSpendBlockEntriesMock(...args),
}));

vi.mock("@/pipeline/notifications/notification-delivery", () => ({
	runNotificationDeliveryJob: (...args: unknown[]) => runNotificationDeliveryJobMock(...args),
	enqueueModelDeprecationNotifications: (...args: unknown[]) => enqueueModelDeprecationNotificationsMock(...args),
}));

vi.mock("@/pipeline/model-discovery", () => ({
	DEFAULT_MODEL_DISCOVERY_SHARD_SIZE: 250,
	DEFAULT_MODEL_DISCOVERY_CONCURRENCY: 8,
	getModelDiscoveryShardCount: vi.fn(() => 4),
	normalizeModelDiscoveryConcurrency: vi.fn((value: number) => value),
	normalizeModelDiscoveryShardSize: vi.fn((value: number) => value),
	runModelDiscoveryJob: (...args: unknown[]) => runModelDiscoveryJobMock(...args),
}));

vi.mock("@/pipeline/audit/io-retention-billing", () => ({
	runGatewayIoRetentionBillingJob: (...args: unknown[]) =>
		runGatewayIoRetentionBillingJobMock(...args),
}));

vi.mock("@/pipeline/classification/data-contribution", () => ({
	pruneExpiredDataContributions: (...args: unknown[]) =>
		pruneExpiredDataContributionsMock(...args),
}));

vi.mock("@/pipeline/privacy/account-deletion", () => ({
	runAccountDeletionPurgeJob: (...args: unknown[]) => runAccountDeletionPurgeJobMock(...args),
}));

vi.mock("@/pipeline/audit/io-retention-expiry", () => ({
	pruneExpiredGatewayIoLogs: (...args: unknown[]) => pruneExpiredGatewayIoLogsMock(...args),
}));

import { handleScheduledEvent } from "./index";

function scheduledEventAt(iso: string): ScheduledController {
	return {
		scheduledTime: Date.parse(iso),
		cron: "*/5 * * * *",
		noRetry: vi.fn(),
	} as unknown as ScheduledController;
}

describe("handleScheduledEvent", () => {
	beforeEach(() => {
		publishCatalogueRevisionMock.mockReset().mockResolvedValue({ revision: "1", changed: false });
		publishCustomerRateLimitTiersMock.mockReset().mockResolvedValue({ workspaces: 0, complete: true });
		clearRuntimeMock.mockReset();
		configureRuntimeMock.mockReset();
		runAsyncWebhookRetriesJobMock.mockReset();
		runBatchReconciliationJobMock.mockReset();
		runBatchProviderWebhookReplayJobMock.mockReset();
		runVideoReconciliationJobMock.mockReset();
		drainEmailOutboxMock.mockReset();
		runModelDiscoveryJobMock.mockReset();
		publicAnnouncementCheckMock.mockReset().mockResolvedValue({ detected: 0, notified: 0, pending: 0, error: null });
		runRecordInsertMock.mockReset().mockResolvedValue({ error: null });
		runRecordUpdateMock.mockReset();
		oauthCleanupRpcMock.mockReset();
		runGatewayIoRetentionBillingJobMock.mockReset();
		pruneExpiredDataContributionsMock.mockReset();
		runPaymentMethodExpiryNotificationJobMock.mockReset();
		enqueueFeedbackRequestEmailsMock.mockClear();
		runMobilePushJobMock.mockReset().mockResolvedValue({ captured: 0, sent: 0 });
		runMobilePushDigestJobMock.mockReset().mockResolvedValue({ built: 0, sent: 0 });
		runSpendLimitWarningSweepMock.mockReset().mockResolvedValue({ budgets: 0, limitedKeys: 0, warned: 0 });
		runDepartmentBudgetAlertSweepMock.mockReset().mockResolvedValue({ budgets: 0, alerted: 0 });
		runSpendGuardrailAlertSweepMock.mockReset().mockResolvedValue({ workspaces: 0, alerted: 0 });
		runNotificationDeliveryJobMock.mockReset().mockResolvedValue({ queued: 0, sent: 0, failed: 0 });
		runSpendRulesSweepMock.mockReset().mockResolvedValue({ dirty: 0, rollover: 0, periodic: 0, evaluated: 0, rules: 0, fired: 0, stateRows: 0, skippedLocked: false, events: [], blocks: [], publish: [] });
		runSpendReportsQueueMock.mockReset().mockResolvedValue({ skippedLocked: false, due: 0, quiet: 0, zeroSpend: 0, queued: 0, emails: 0, reports: [] });
		runKeySpikeSweepMock.mockReset().mockResolvedValue({ alerts: 0, paused: [], invalidated: 0, invalidationFailed: 0 });
		runLowBalanceEmailSweepMock.mockReset().mockResolvedValue({ skipped: false, watched: 0, firstSeen: 0, dropped: 0, rearmed: 0, coveredByTopUp: 0, waiting: 0, emailed: 0, emails: [], automationSent: 0, automationFailed: 0 });
		publishSweepSpendBlockEntriesMock.mockReset().mockResolvedValue({ published: 0, failed: 0 });
		reconcileSpendBlockEntriesMock.mockReset().mockResolvedValue({ workspaces: 0, published: 0, failed: 0, truncated: false });
		enqueueModelDeprecationNotificationsMock.mockReset().mockResolvedValue({ workspaces: 0, enqueued: 0 });
		runAccountDeletionPurgeJobMock.mockReset().mockResolvedValue({
			claimed: 0,
			completed: 0,
			failed: 0,
			deadlineMissed: 0,
			r2ObjectsDeleted: 0,
			kvKeysDeleted: 0,
		});
		pruneExpiredGatewayIoLogsMock.mockReset().mockResolvedValue({ selected: 0, deleted: 0, failed: 0 });
		oauthCleanupRpcMock.mockResolvedValue({ error: null });
		runAsyncWebhookRetriesJobMock.mockResolvedValue({
			startedAt: "2026-06-10T00:05:00.000Z",
			finishedAt: "2026-06-10T00:05:01.000Z",
			jobsScanned: 2,
			deliveriesRetried: 1,
			deliveriesSucceeded: 1,
			deliveriesStillPending: 0,
			deliveriesFailedPermanently: 0,
		});
		runBatchReconciliationJobMock.mockResolvedValue({});
		runBatchProviderWebhookReplayJobMock.mockResolvedValue({ eventsScanned: 0, eventsProcessed: 0, eventsFailed: 0 });
		runVideoReconciliationJobMock.mockResolvedValue({});
		drainEmailOutboxMock.mockResolvedValue({ processed: 0, failed: 0 });
		runModelDiscoveryJobMock.mockResolvedValue({});
		runGatewayIoRetentionBillingJobMock.mockResolvedValue({
			processed: 0,
			charged: 0,
			grace: 0,
			suspended: 0,
			skipped: 0,
			prunedObjects: 0,
			warningsQueued: 0,
			failed: 0,
		});
		pruneExpiredDataContributionsMock.mockResolvedValue({ deleted: 0, failed: 0 });
		runPaymentMethodExpiryNotificationJobMock.mockResolvedValue({ checked: 0, enqueued: 0, failed: 0 });
	});

	it("runs async webhook retries on five-minute core job ticks by default", async () => {
		const env = {
			ENV: "prod",
			ACCOUNT_DELETION_PURGE_ENABLED: "true",
			ASYNC_WEBHOOK_RETRIES_LIMIT_PER_KIND: "37",
			ASYNC_WEBHOOK_RETRIES_MAX_DELIVERIES: "11",
		} as any;

		await handleScheduledEvent(scheduledEventAt("2026-06-10T00:05:00.000Z"), env);

		expect(runAsyncWebhookRetriesJobMock).toHaveBeenCalledWith({
			limitPerKind: 37,
			maxDeliveries: 11,
		});
		expect(runBatchProviderWebhookReplayJobMock).toHaveBeenCalledWith({ limit: 100 });
		expect(configureRuntimeMock).toHaveBeenCalledWith(env);
		expect(clearRuntimeMock).toHaveBeenCalled();
		expect(oauthCleanupRpcMock).toHaveBeenCalledWith("cleanup_expired_oauth_artifacts");
		// Uncollected key request secrets are wiped on every 5-minute tick, whether or not anyone polls.
		expect(oauthCleanupRpcMock).toHaveBeenCalledWith("wipe_expired_api_key_request_secrets");
		expect(oauthCleanupRpcMock).toHaveBeenCalledWith("process_v2_analytics_outbox", {
			p_limit: 250,
		});
		expect(oauthCleanupRpcMock).toHaveBeenCalledWith("prune_otel_export_outbox", { p_limit: 5000 });
		expect(runModelDiscoveryJobMock).not.toHaveBeenCalled();
		expect(pruneExpiredDataContributionsMock).toHaveBeenCalledWith(1000);
		expect(pruneExpiredGatewayIoLogsMock).toHaveBeenCalledWith({
			asOf: new Date("2026-06-10T00:05:00.000Z"),
			limit: 250,
		});
		expect(runAccountDeletionPurgeJobMock).toHaveBeenCalledTimes(1);
	});

	it("publishes customer rate-limit tiers on core ticks only when its own switch is on", async () => {
		const tick = scheduledEventAt("2026-06-10T00:05:00.000Z");
		await handleScheduledEvent(tick, { ENV: "prod", CUSTOMER_RATE_LIMIT_LADDER_ENABLED: "true" } as any);
		expect(publishCustomerRateLimitTiersMock).not.toHaveBeenCalled();
		const env = { ENV: "prod", CUSTOMER_RATE_LIMIT_TIER_PUBLISHER_ENABLED: "true", CUSTOMER_RATE_LIMIT_LADDER: "{}" } as any;
		await handleScheduledEvent(scheduledEventAt("2026-06-10T00:06:00.000Z"), env);
		expect(publishCustomerRateLimitTiersMock).not.toHaveBeenCalled();
		// Runs with the ladder itself still disabled, so the backfill precedes enforcement.
		await handleScheduledEvent(tick, env);
		expect(publishCustomerRateLimitTiersMock).toHaveBeenCalledWith({ ladderRaw: "{}" });
		publishCustomerRateLimitTiersMock.mockRejectedValueOnce(new Error("db down"));
		const error = vi.spyOn(console, "error").mockImplementation(() => {});
		await expect(handleScheduledEvent(tick, env)).resolves.toBeUndefined();
		expect(error).toHaveBeenCalledWith("customer_rate_limit_tiers_scheduled_failed", expect.anything());
		error.mockRestore();
	});

	it("does not let staging claim the shared account-deletion queue", async () => {
		await handleScheduledEvent(
			scheduledEventAt("2026-06-10T00:05:00.000Z"),
			{ ENV: "staging", ACCOUNT_DELETION_PURGE_ENABLED: "true" } as any,
		);

		expect(runAccountDeletionPurgeJobMock).not.toHaveBeenCalled();
	});

	it("fails closed when the production deletion worker is not explicitly enabled", async () => {
		await handleScheduledEvent(
			scheduledEventAt("2026-06-10T00:05:00.000Z"),
			{ ENV: "prod" } as any,
		);

		expect(runAccountDeletionPurgeJobMock).not.toHaveBeenCalled();
	});

	it("prunes the Broadcast export outbox only on core ticks, even with export disabled", async () => {
		await handleScheduledEvent(scheduledEventAt("2026-06-10T00:06:00.000Z"), {} as any);
		expect(oauthCleanupRpcMock).not.toHaveBeenCalledWith("prune_otel_export_outbox", expect.anything());
		oauthCleanupRpcMock.mockClear();
		await handleScheduledEvent(scheduledEventAt("2026-06-10T00:05:00.000Z"), { OTEL_EXPORT_ENABLED: "false" } as any);
		expect(oauthCleanupRpcMock).toHaveBeenCalledWith("prune_otel_export_outbox", { p_limit: 5000 });
		expect(oauthCleanupRpcMock).not.toHaveBeenCalledWith("claim_otel_export_outbox", expect.anything());
	});

	it("allows the v2 analytics outbox batch size to be configured", async () => {
		await handleScheduledEvent(
			scheduledEventAt("2026-06-10T00:05:00.000Z"),
			{ V2_ANALYTICS_OUTBOX_LIMIT: "900" } as any,
		);

		expect(oauthCleanupRpcMock).toHaveBeenCalledWith("process_v2_analytics_outbox", {
			p_limit: 900,
		});
	});

	it("skips async webhook retries when explicitly disabled", async () => {
		await handleScheduledEvent(
			scheduledEventAt("2026-06-10T00:05:00.000Z"),
			{
				ASYNC_WEBHOOK_RETRIES_ENABLED: "false",
				BATCH_PROVIDER_WEBHOOK_REPLAY_ENABLED: "false",
			} as any,
		);

		expect(runAsyncWebhookRetriesJobMock).not.toHaveBeenCalled();
		expect(runBatchProviderWebhookReplayJobMock).not.toHaveBeenCalled();
	});

	it("does not run core async jobs on non-core ticks", async () => {
		await handleScheduledEvent(scheduledEventAt("2026-06-10T00:01:00.000Z"), {} as any);

		expect(runAsyncWebhookRetriesJobMock).not.toHaveBeenCalled();
		expect(runBatchReconciliationJobMock).not.toHaveBeenCalled();
		expect(runBatchProviderWebhookReplayJobMock).not.toHaveBeenCalled();
		expect(runVideoReconciliationJobMock).not.toHaveBeenCalled();
	});

	it("creates one parent run before announcement writes and finishes it", async () => {
		publicAnnouncementCheckMock.mockImplementationOnce(async ({ ensureRun }: { ensureRun: () => Promise<void> }) => {
			await ensureRun();
			await ensureRun();
			return { detected: 1, notified: 1, pending: 0, error: null };
		});

		await handleScheduledEvent(scheduledEventAt("2026-06-10T00:01:00.000Z"), {} as any);

		expect(runRecordInsertMock).toHaveBeenCalledTimes(1);
		expect(runRecordInsertMock).toHaveBeenCalledWith(expect.objectContaining({
			trigger: "scheduled",
			source: "public_model_announcements",
			status: "running",
		}));
		expect(runRecordUpdateMock).toHaveBeenCalledWith(expect.objectContaining({
			status: "completed",
			changes_count: 1,
		}));
	});

	it("skips the announcement check while the catalogue is unchanged since a quiet check", async () => {
		publicAnnouncementCheckMock.mockClear();
		recordPublicAnnouncementCheckMock.mockClear();
		readPublicAnnouncementGateMock.mockResolvedValueOnce({ skip: true, revision: "1" });

		await handleScheduledEvent(scheduledEventAt("2026-06-10T00:01:00.000Z"), {} as any);

		expect(publicAnnouncementCheckMock).not.toHaveBeenCalled();
		expect(recordPublicAnnouncementCheckMock).not.toHaveBeenCalled();
	});

	it("records quiet checks and clears the record while announcements are pending", async () => {
		publicAnnouncementCheckMock.mockResolvedValueOnce({ enabled: true, detected: 0, notified: 0, pending: 0, error: null });
		await handleScheduledEvent(scheduledEventAt("2026-06-10T00:01:00.000Z"), {} as any);
		expect(recordPublicAnnouncementCheckMock).toHaveBeenLastCalledWith("1", true);

		publicAnnouncementCheckMock.mockResolvedValueOnce({ enabled: true, detected: 1, notified: 0, pending: 1, error: null });
		await handleScheduledEvent(scheduledEventAt("2026-06-10T00:02:00.000Z"), {} as any);
		expect(recordPublicAnnouncementCheckMock).toHaveBeenLastCalledWith("1", false);
	});

	it("honors the model discovery kill switch", async () => {
		await handleScheduledEvent(
			scheduledEventAt("2026-06-10T00:00:00.000Z"),
			{ MODEL_DISCOVERY_ENABLED: "false" } as any,
		);

		expect(runModelDiscoveryJobMock).not.toHaveBeenCalled();
	});

	it("can run all provider checks in one Cloudflare invocation", async () => {
		await handleScheduledEvent(
			scheduledEventAt("2026-06-10T00:00:00.000Z"),
			{
				MODEL_DISCOVERY_ENABLED: "true",
				MODEL_DISCOVERY_SHARDING_ENABLED: "false",
				MODEL_DISCOVERY_CONCURRENCY: "12",
			} as any,
		);

		expect(runModelDiscoveryJobMock).toHaveBeenCalledWith({
			trigger: "scheduled",
			source: "cloudflare_cron:all-providers",
			scheduledAtIso: "2026-06-10T00:00:00.000Z",
			shardIndex: 0,
			shardCount: 1,
			concurrency: 12,
			notify: true,
			prune: true,
		});
	});

	it("publishes the catalogue revision every minute when the context bundle is enabled", async () => {
		const env = { GATEWAY_CONTEXT_BUNDLE_ENABLED: "true" } as any;
		await handleScheduledEvent(scheduledEventAt("2026-06-10T00:01:00.000Z"), env);
		await handleScheduledEvent(scheduledEventAt("2026-06-10T00:02:00.000Z"), env);
		expect(publishCatalogueRevisionMock).toHaveBeenCalledTimes(2);
		await handleScheduledEvent(scheduledEventAt("2026-06-10T00:04:00.000Z"), {} as any);
		expect(publishCatalogueRevisionMock).toHaveBeenCalledTimes(2);
	});

	it("keeps running core jobs when the catalogue revision publication fails", async () => {
		publishCatalogueRevisionMock.mockRejectedValueOnce(new Error("rpc down"));
		const env = { GATEWAY_CONTEXT_BUNDLE_ENABLED: "true" } as any;
		await expect(handleScheduledEvent(scheduledEventAt("2026-06-10T00:01:00.000Z"), env)).resolves.toBeUndefined();
		expect(clearRuntimeMock).toHaveBeenCalled();
	});

	it("runs I/O retention billing on the daily billing tick", async () => {
		const env = {
			GATEWAY_IO_RETENTION_BILLING_ENABLED: "true",
			GATEWAY_IO_RETENTION_BILLING_LIMIT: "12",
			GATEWAY_IO_RETENTION_GRACE_DAYS: "9",
			GATEWAY_IO_RETENTION_PRICE_PER_MILLION_UNITS_NANOS: "7000000000",
			GATEWAY_IO_RETENTION_PRUNE_LIMIT: "44",
		} as any;

		await handleScheduledEvent(scheduledEventAt("2026-06-10T00:10:00.000Z"), env);

		expect(runGatewayIoRetentionBillingJobMock).toHaveBeenCalledWith({
			asOf: new Date("2026-06-10T00:10:00.000Z"),
			limit: 12,
			graceDays: 9,
			pricePerMillionUnitsNanos: 7000000000,
			pruneLimit: 44,
		});
	});

	it("checks saved payment methods for expiry once per day", async () => {
		const env = { STRIPE_SECRET_KEY: "sk_test_example" } as any;

		await handleScheduledEvent(scheduledEventAt("2026-06-10T00:20:00.000Z"), env);

		expect(runPaymentMethodExpiryNotificationJobMock).toHaveBeenCalledTimes(1);
	});

	it("queues feedback request emails once a day only when explicitly enabled with a sender", async () => {
		const enabled = {
			FEEDBACK_REQUEST_EMAILS_ENABLED: "true",
			FEEDBACK_REQUEST_FROM_EMAIL: "Daniel <daniel@example.com>",
			RESEND_API_KEY: "re_test",
		} as any;

		await handleScheduledEvent(scheduledEventAt("2026-06-10T10:05:00.000Z"), { ...enabled, FEEDBACK_REQUEST_EMAILS_ENABLED: "false" });
		await handleScheduledEvent(scheduledEventAt("2026-06-10T10:05:00.000Z"), { ...enabled, FEEDBACK_REQUEST_FROM_EMAIL: "" });
		await handleScheduledEvent(scheduledEventAt("2026-06-10T10:05:00.000Z"), { ...enabled, FEEDBACK_REQUEST_EMAILS_ENABLED: undefined });
		await handleScheduledEvent(scheduledEventAt("2026-06-10T10:10:00.000Z"), enabled);
		expect(enqueueFeedbackRequestEmailsMock).not.toHaveBeenCalled();

		await handleScheduledEvent(scheduledEventAt("2026-06-10T10:05:00.000Z"), enabled);
		expect(enqueueFeedbackRequestEmailsMock).toHaveBeenCalledTimes(1);
	});

	it("sweeps for budget warnings every 15 minutes before sending pushes, only where mobile push runs", async () => {
		const log = vi.spyOn(console, "log").mockImplementation(() => {});
		try {
			await handleScheduledEvent(scheduledEventAt("2026-06-10T10:15:00.000Z"), {} as any);
			await handleScheduledEvent(scheduledEventAt("2026-06-10T10:05:00.000Z"), { MOBILE_PUSH_ENABLED: "true" } as any);
			await handleScheduledEvent(scheduledEventAt("2026-06-10T10:20:00.000Z"), { MOBILE_PUSH_ENABLED: "true" } as any);
			expect(runSpendLimitWarningSweepMock).not.toHaveBeenCalled();
			expect(runDepartmentBudgetAlertSweepMock).not.toHaveBeenCalled();

			runMobilePushJobMock.mockClear();
			await handleScheduledEvent(scheduledEventAt("2026-06-10T10:15:00.000Z"), { MOBILE_PUSH_ENABLED: "true" } as any);
			expect(runSpendLimitWarningSweepMock).toHaveBeenCalledTimes(1);
			expect(runDepartmentBudgetAlertSweepMock).toHaveBeenCalledTimes(1);
			expect(runSpendGuardrailAlertSweepMock).toHaveBeenCalledTimes(1);
			expect(runSpendGuardrailAlertSweepMock.mock.invocationCallOrder[0]).toBeLessThan(runMobilePushJobMock.mock.invocationCallOrder[0]);
			expect(runSpendLimitWarningSweepMock.mock.invocationCallOrder[0]).toBeLessThan(runMobilePushJobMock.mock.invocationCallOrder[0]);
			expect(runDepartmentBudgetAlertSweepMock.mock.invocationCallOrder[0]).toBeLessThan(runMobilePushJobMock.mock.invocationCallOrder[0]);
			expect(log).not.toHaveBeenCalledWith("spend_limit_warnings_swept", expect.anything());
			expect(log).not.toHaveBeenCalledWith("department_budget_alerts_swept", expect.anything());

			runSpendLimitWarningSweepMock.mockResolvedValueOnce({ budgets: 1, limitedKeys: 3, warned: 2 });
			await handleScheduledEvent(scheduledEventAt("2026-06-10T10:30:00.000Z"), { MOBILE_PUSH_ENABLED: "true" } as any);
			expect(log).toHaveBeenCalledWith("spend_limit_warnings_swept", { budgets: 1, limitedKeys: 3, warned: 2 });

			runDepartmentBudgetAlertSweepMock.mockResolvedValueOnce({ budgets: 2, alerted: 1 });
			await handleScheduledEvent(scheduledEventAt("2026-06-10T10:00:00.000Z"), { MOBILE_PUSH_ENABLED: "true" } as any);
			expect(log).toHaveBeenCalledWith("department_budget_alerts_swept", { budgets: 2, alerted: 1 });

			// A failed sweep does not stop the pushes.
			runMobilePushJobMock.mockClear();
			runSpendLimitWarningSweepMock.mockRejectedValueOnce(new Error("timeout"));
			const error = vi.spyOn(console, "error").mockImplementation(() => {});
			await handleScheduledEvent(scheduledEventAt("2026-06-10T10:45:00.000Z"), { MOBILE_PUSH_ENABLED: "true" } as any);
			expect(error).toHaveBeenCalledWith("spend_limit_sweep_scheduled_failed", expect.anything());
			expect(runMobilePushJobMock).toHaveBeenCalledTimes(1);

			// Nor does it hold back the other sweep's alerts.
			error.mockClear();
			runSpendLimitWarningSweepMock.mockResolvedValueOnce({ budgets: 1, limitedKeys: 3, warned: 1 });
			runDepartmentBudgetAlertSweepMock.mockRejectedValueOnce(new Error("department timeout"));
			await handleScheduledEvent(scheduledEventAt("2026-06-10T11:00:00.000Z"), { MOBILE_PUSH_ENABLED: "true" } as any);
			expect(log).toHaveBeenCalledWith("spend_limit_warnings_swept", { budgets: 1, limitedKeys: 3, warned: 1 });
			expect(error).toHaveBeenCalledWith("spend_limit_sweep_scheduled_failed", expect.anything());
			error.mockRestore();
		} finally {
			log.mockRestore();
		}
	});

	it("exports every spend sweep outcome even when several sweeps fail", async () => {
		const sent: string[] = [];
		const fetch = vi.spyOn(globalThis, "fetch").mockImplementation(async (_url, init) => {
			sent.push(String(init?.body));
			return Response.json({});
		});
		const error = vi.spyOn(console, "error").mockImplementation(() => {});
		try {
			runSpendLimitWarningSweepMock.mockRejectedValueOnce(new Error("private warning error", { cause: { code: "57014" } }));
			runDepartmentBudgetAlertSweepMock.mockRejectedValueOnce(new Error("private department error", { cause: { code: "PGRST202" } }));
			await handleScheduledEvent(scheduledEventAt("2026-06-10T10:45:00.000Z"), {
				MOBILE_PUSH_ENABLED: "true", ENV: "staging", CF_VERSION_METADATA: { id: "fixture-version" },
				PLATFORM_TELEMETRY_ENABLED: "true", GRAFANA_OTLP_ENDPOINT: "https://otlp-gateway-prod-eu-west-0.grafana.net/otlp",
				GRAFANA_OTLP_AUTHORIZATION: "Basic dGVzdA==",
			});
			const records = sent.flatMap(body => JSON.parse(body).resourceLogs[0].scopeLogs[0].logRecords)
				.map((record: { body: { stringValue: string } }) => JSON.parse(record.body.stringValue));
			expect(records).toEqual(expect.arrayContaining([
				expect.objectContaining({ job: "spend_limit_warnings", outcome: "error", error_code: "57014", release: "fixture-version" }),
				expect.objectContaining({ job: "department_budget_alerts", outcome: "error", error_code: "PGRST202" }),
				expect.objectContaining({ job: "spend_guardrail_alerts", outcome: "completed" }),
				expect.objectContaining({ job: "spend_limit_sweep", outcome: "error" }),
			]));
			expect(sent.join()).not.toContain("private warning error");
			expect(sent.join()).not.toContain("private department error");
			expect(runMobilePushJobMock).toHaveBeenCalledTimes(1);
		} finally {
			fetch.mockRestore();
			error.mockRestore();
		}
	});

	it("starts blocks and republishes gateway entries only with SPEND_RULE_BLOCKS_ENABLED, reconciling every quarter hour", async () => {
		const log = vi.spyOn(console, "log").mockImplementation(() => {});
		try {
			const env = { SPEND_RULES_ENABLED: "true", SPEND_RULE_BLOCKS_ENABLED: "true" } as any;
			const changes = [
				{ workspaceId: "ws_1", blockId: "b1", ruleId: "r1", state: "started", reason: null, eventId: "e1" },
				{ workspaceId: "ws_2", blockId: "b2", ruleId: "r2", state: "lifted", reason: "period_reset", eventId: "e2" },
			];
			runSpendRulesSweepMock.mockResolvedValueOnce({ dirty: 1, rollover: 1, periodic: 0, evaluated: 2, rules: 2, fired: 0, stateRows: 0, skippedLocked: false, events: [], blocks: changes, publish: ["ws_1"] });
			publishSweepSpendBlockEntriesMock.mockResolvedValueOnce({ published: 2, failed: 0 });
			await handleScheduledEvent(scheduledEventAt("2026-06-10T10:05:00.000Z"), env);
			expect(runSpendRulesSweepMock).toHaveBeenCalledWith({ blocks: true });
			expect(publishSweepSpendBlockEntriesMock).toHaveBeenCalledTimes(1);
			expect(log).toHaveBeenCalledWith("spend_rules_swept", expect.objectContaining({ blocks_started: 1, blocks_lifted: 1, entries_published: 2, entries_failed: 0 }));
			expect(reconcileSpendBlockEntriesMock).not.toHaveBeenCalled();

			reconcileSpendBlockEntriesMock.mockResolvedValueOnce({ workspaces: 3, published: 3, failed: 0, truncated: false });
			await handleScheduledEvent(scheduledEventAt("2026-06-10T10:15:00.000Z"), env);
			expect(reconcileSpendBlockEntriesMock).toHaveBeenCalledTimes(1);
			expect(log).toHaveBeenCalledWith("spend_block_entries_reconciled", { workspaces: 3, published: 3, failed: 0, truncated: false });

			reconcileSpendBlockEntriesMock.mockClear();
			await handleScheduledEvent(scheduledEventAt("2026-06-10T10:30:00.000Z"), { SPEND_RULES_ENABLED: "true", SPEND_RULE_BLOCKS_ENABLED: "false" } as any);
			expect(reconcileSpendBlockEntriesMock).not.toHaveBeenCalled();
		} finally {
			log.mockRestore();
		}
	});

	it("sweeps spend rules every five minutes only when enabled, before deliveries, logging only real work", async () => {
		const log = vi.spyOn(console, "log").mockImplementation(() => {});
		try {
			await handleScheduledEvent(scheduledEventAt("2026-06-10T10:05:00.000Z"), {} as any);
			await handleScheduledEvent(scheduledEventAt("2026-06-10T10:05:00.000Z"), { SPEND_RULES_ENABLED: "false" } as any);
			expect(runSpendRulesSweepMock).not.toHaveBeenCalled();

			await handleScheduledEvent(scheduledEventAt("2026-06-10T10:06:00.000Z"), { SPEND_RULES_ENABLED: "true" } as any);
			expect(runSpendRulesSweepMock).not.toHaveBeenCalled();

			runNotificationDeliveryJobMock.mockClear();
			await handleScheduledEvent(scheduledEventAt("2026-06-10T10:10:00.000Z"), { SPEND_RULES_ENABLED: "true" } as any);
			expect(runSpendRulesSweepMock).toHaveBeenCalledTimes(1);
			expect(runSpendRulesSweepMock.mock.invocationCallOrder[0]).toBeLessThan(runNotificationDeliveryJobMock.mock.invocationCallOrder[0]);
			expect(log).not.toHaveBeenCalledWith("spend_rules_swept", expect.anything());

			runSpendRulesSweepMock.mockResolvedValueOnce({ dirty: 2, rollover: 0, periodic: 1, evaluated: 3, rules: 7, fired: 1, stateRows: 1, skippedLocked: false, events: [{ workspaceId: "ws_1" }], blocks: [], publish: [] });
			await handleScheduledEvent(scheduledEventAt("2026-06-10T10:15:00.000Z"), { SPEND_RULES_ENABLED: "true" } as any);
			expect(log).toHaveBeenCalledWith("spend_rules_swept", {
				dirty: 2, rollover: 0, periodic: 1, evaluated: 3, rules: 7, fired: 1, stateRows: 1, skippedLocked: false, events: 1,
				blocks_started: 0, blocks_lifted: 0, entries_published: 0, entries_failed: 0,
			});
			// Blocks stay off (and nothing is published) unless SPEND_RULE_BLOCKS_ENABLED is on.
			expect(runSpendRulesSweepMock).toHaveBeenLastCalledWith({ blocks: false });
			expect(publishSweepSpendBlockEntriesMock).not.toHaveBeenCalled();

			// A failed sweep does not stop the deliveries.
			runNotificationDeliveryJobMock.mockClear();
			runSpendRulesSweepMock.mockRejectedValueOnce(new Error("timeout"));
			const error = vi.spyOn(console, "error").mockImplementation(() => {});
			await handleScheduledEvent(scheduledEventAt("2026-06-10T10:20:00.000Z"), { SPEND_RULES_ENABLED: "true" } as any);
			expect(error).toHaveBeenCalledWith("spend_rules_scheduled_failed", expect.anything());
			expect(runNotificationDeliveryJobMock).toHaveBeenCalledTimes(1);
			error.mockRestore();
		} finally {
			log.mockRestore();
		}
	});

	it("sweeps key spikes only when KEY_SPIKE_PROTECTION_ENABLED is exactly \"true\"", async () => {
		for (const env of [{}, { KEY_SPIKE_PROTECTION_ENABLED: "false" }, { KEY_SPIKE_PROTECTION_ENABLED: "1" }]) {
			await handleScheduledEvent(scheduledEventAt("2026-10-19T08:30:00.000Z"), env as any);
		}
		expect(runKeySpikeSweepMock).not.toHaveBeenCalled();
		await handleScheduledEvent(scheduledEventAt("2026-10-19T08:30:00.000Z"), { KEY_SPIKE_PROTECTION_ENABLED: "true" } as any);
		expect(runKeySpikeSweepMock).toHaveBeenCalledTimes(1);
	});

	it("queues spend reports every five minutes only with SPEND_REPORTS_ENABLED, after spend rules and before the outbox drain", async () => {
		const log = vi.spyOn(console, "log").mockImplementation(() => {});
		try {
			// Off unless the flag is exactly "true": nothing is queued, so no report email can go out.
			for (const env of [{}, { SPEND_REPORTS_ENABLED: "false" }, { SPEND_REPORTS_ENABLED: "1" }, { SPEND_RULES_ENABLED: "true" }]) {
				await handleScheduledEvent(scheduledEventAt("2026-10-19T08:30:00.000Z"), env as any);
			}
			expect(runSpendReportsQueueMock).not.toHaveBeenCalled();

			await handleScheduledEvent(scheduledEventAt("2026-10-19T08:31:00.000Z"), { SPEND_REPORTS_ENABLED: "true" } as any);
			expect(runSpendReportsQueueMock).not.toHaveBeenCalled();

			drainEmailOutboxMock.mockReset().mockResolvedValue({ processed: 0, failed: 0 });
			runNotificationDeliveryJobMock.mockClear();
			runSpendReportsQueueMock.mockResolvedValueOnce({ skippedLocked: false, due: 3, quiet: 1, zeroSpend: 1, queued: 1, emails: 2, reports: [{ workspaceId: "ws_1" }] });
			await handleScheduledEvent(scheduledEventAt("2026-10-19T08:35:00.000Z"), { SPEND_REPORTS_ENABLED: "true", SPEND_RULES_ENABLED: "true", RESEND_API_KEY: "re_test" } as any);
			expect(runSpendReportsQueueMock).toHaveBeenCalledTimes(1);
			expect(runSpendReportsQueueMock).toHaveBeenCalledWith();
			expect(runSpendRulesSweepMock.mock.invocationCallOrder[0]).toBeLessThan(runSpendReportsQueueMock.mock.invocationCallOrder[0]);
			expect(runSpendReportsQueueMock.mock.invocationCallOrder[0]).toBeLessThan(drainEmailOutboxMock.mock.invocationCallOrder[0]);
			expect(runSpendReportsQueueMock.mock.invocationCallOrder[0]).toBeLessThan(runNotificationDeliveryJobMock.mock.invocationCallOrder[0]);
			expect(log).toHaveBeenCalledWith("spend_reports_queued", { skippedLocked: false, due: 3, quiet: 1, zeroSpend: 1, queued: 1, emails: 2, workspaces: ["ws_1"] });

			// An idle run logs nothing; a failed one is logged and does not stop the deliveries.
			log.mockClear();
			await handleScheduledEvent(scheduledEventAt("2026-10-19T08:40:00.000Z"), { SPEND_REPORTS_ENABLED: "true" } as any);
			expect(log).not.toHaveBeenCalledWith("spend_reports_queued", expect.anything());
			runNotificationDeliveryJobMock.mockClear();
			runSpendReportsQueueMock.mockRejectedValueOnce(new Error("timeout"));
			const error = vi.spyOn(console, "error").mockImplementation(() => {});
			await handleScheduledEvent(scheduledEventAt("2026-10-19T08:45:00.000Z"), { SPEND_REPORTS_ENABLED: "true" } as any);
			expect(error).toHaveBeenCalledWith("spend_reports_scheduled_failed", expect.anything());
			expect(runNotificationDeliveryJobMock).toHaveBeenCalledTimes(1);
			error.mockRestore();
		} finally {
			log.mockRestore();
		}
	});

	it("sweeps low-balance emails every five minutes whatever SPEND_RULES_ENABLED says, before the outbox drain", async () => {
		const log = vi.spyOn(console, "log").mockImplementation(() => {});
		try {
			await handleScheduledEvent(scheduledEventAt("2026-06-10T10:06:00.000Z"), {} as any);
			expect(runLowBalanceEmailSweepMock).not.toHaveBeenCalled();

			drainEmailOutboxMock.mockReset().mockResolvedValue({ processed: 0, failed: 0 });
			runNotificationDeliveryJobMock.mockClear();
			await handleScheduledEvent(scheduledEventAt("2026-06-10T10:05:00.000Z"), { SPEND_RULES_ENABLED: "false", RESEND_API_KEY: "re_test" } as any);
			expect(runLowBalanceEmailSweepMock).toHaveBeenCalledTimes(1);
			expect(runSpendRulesSweepMock).not.toHaveBeenCalled();
			expect(runLowBalanceEmailSweepMock.mock.invocationCallOrder[0]).toBeLessThan(drainEmailOutboxMock.mock.invocationCallOrder[0]);
			expect(runLowBalanceEmailSweepMock.mock.invocationCallOrder[0]).toBeLessThan(runNotificationDeliveryJobMock.mock.invocationCallOrder[0]);
			expect(log).not.toHaveBeenCalledWith("low_balance_emails_swept", expect.anything());

			runLowBalanceEmailSweepMock.mockResolvedValueOnce({ skipped: false, watched: 4, firstSeen: 0, dropped: 1, rearmed: 0, coveredByTopUp: 0, waiting: 0, emailed: 1, emails: [{ id: "e1" }], automationSent: 1, automationFailed: 0 });
			await handleScheduledEvent(scheduledEventAt("2026-06-10T10:10:00.000Z"), {} as any);
			expect(log).toHaveBeenCalledWith("low_balance_emails_swept", {
				skipped: false, watched: 4, firstSeen: 0, dropped: 1, rearmed: 0, coveredByTopUp: 0, waiting: 0, emailed: 1, emails: 1, automationSent: 1, automationFailed: 0,
			});

			// A failed sweep does not stop the deliveries.
			runNotificationDeliveryJobMock.mockClear();
			runLowBalanceEmailSweepMock.mockRejectedValueOnce(new Error("timeout"));
			const error = vi.spyOn(console, "error").mockImplementation(() => {});
			await handleScheduledEvent(scheduledEventAt("2026-06-10T10:15:00.000Z"), {} as any);
			expect(error).toHaveBeenCalledWith("low_balance_emails_scheduled_failed", expect.anything());
			expect(runNotificationDeliveryJobMock).toHaveBeenCalledTimes(1);
			error.mockRestore();
		} finally {
			log.mockRestore();
		}
	});

	it("runs mobile push every five minutes only when explicitly enabled, logging only real work", async () => {
		const log = vi.spyOn(console, "log").mockImplementation(() => {});
		try {
			await handleScheduledEvent(scheduledEventAt("2026-06-10T10:05:00.000Z"), {} as any);
			await handleScheduledEvent(scheduledEventAt("2026-06-10T10:05:00.000Z"), { MOBILE_PUSH_ENABLED: "false" } as any);
			await handleScheduledEvent(scheduledEventAt("2026-06-10T10:06:00.000Z"), { MOBILE_PUSH_ENABLED: "true" } as any);
			expect(runMobilePushJobMock).not.toHaveBeenCalled();

			await handleScheduledEvent(scheduledEventAt("2026-06-10T10:05:00.000Z"), { MOBILE_PUSH_ENABLED: "true", EXPO_ACCESS_TOKEN: "expo-token" } as any);
			expect(runMobilePushJobMock).toHaveBeenCalledWith({ accessToken: "expo-token" });
			expect(log).not.toHaveBeenCalledWith("mobile_push_completed", expect.anything());

			runMobilePushJobMock.mockResolvedValueOnce({ captured: 1, sent: 2 });
			await handleScheduledEvent(scheduledEventAt("2026-06-10T10:10:00.000Z"), { MOBILE_PUSH_ENABLED: "true" } as any);
			expect(log).toHaveBeenCalledWith("mobile_push_completed", { captured: 1, sent: 2 });
		} finally {
			log.mockRestore();
		}
	});

	it("runs the weekly digest with mobile push, before it, and never lets it stop catalogue pushes", async () => {
		const log = vi.spyOn(console, "log").mockImplementation(() => {});
		const errors = vi.spyOn(console, "error").mockImplementation(() => {});
		try {
			await handleScheduledEvent(scheduledEventAt("2026-06-10T10:05:00.000Z"), { MOBILE_PUSH_ENABLED: "false" } as any);
			expect(runMobilePushDigestJobMock).not.toHaveBeenCalled();

			await handleScheduledEvent(scheduledEventAt("2026-06-10T10:05:00.000Z"), { MOBILE_PUSH_ENABLED: "true", EXPO_ACCESS_TOKEN: "expo-token" } as any);
			expect(runMobilePushDigestJobMock).toHaveBeenCalledWith({ accessToken: "expo-token" });
			expect(runMobilePushDigestJobMock.mock.invocationCallOrder[0]).toBeLessThan(runMobilePushJobMock.mock.invocationCallOrder[0]);
			expect(log).not.toHaveBeenCalledWith("mobile_push_digest_completed", expect.anything());

			runMobilePushDigestJobMock.mockResolvedValueOnce({ built: 1, sent: 2 });
			await handleScheduledEvent(scheduledEventAt("2026-06-10T10:10:00.000Z"), { MOBILE_PUSH_ENABLED: "true" } as any);
			expect(log).toHaveBeenCalledWith("mobile_push_digest_completed", { built: 1, sent: 2 });

			runMobilePushJobMock.mockClear();
			runMobilePushDigestJobMock.mockRejectedValueOnce(new Error("mobile_push_digest_claim_failed:boom"));
			await handleScheduledEvent(scheduledEventAt("2026-06-10T10:15:00.000Z"), { MOBILE_PUSH_ENABLED: "true" } as any);
			expect(errors).toHaveBeenCalledWith("mobile_push_digest_failed", expect.anything());
			expect(runMobilePushJobMock).toHaveBeenCalledTimes(1);
		} finally {
			log.mockRestore();
			errors.mockRestore();
		}
	});
});
