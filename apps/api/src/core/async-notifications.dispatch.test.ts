import { beforeEach, describe, expect, it, vi } from "vitest";

const getAsyncOperationMock = vi.fn();
const listAsyncOperationsMock = vi.fn();
const patchAsyncOperationMetaMock = vi.fn();
const claimAsyncWebhookDeliveryMock = vi.fn();
const completeAsyncWebhookDeliveryMock = vi.fn();
const releaseAsyncWebhookDeliveryClaimMock = vi.fn();
const getWebhookEndpointSigningConfigMock = vi.fn();

vi.mock("@/runtime/env", () => ({
	dispatchBackground: (promise: Promise<unknown>) => void promise,
	getBindings: () => ({}),
}));

vi.mock("@core/async-operations", () => ({
	claimAsyncWebhookDelivery: (...args: any[]) => claimAsyncWebhookDeliveryMock(...args),
	completeAsyncWebhookDelivery: (...args: any[]) => completeAsyncWebhookDeliveryMock(...args),
	getAsyncOperation: (...args: any[]) => getAsyncOperationMock(...args),
	listAsyncOperations: (...args: any[]) => listAsyncOperationsMock(...args),
	listPendingAsyncWebhookDeliveries: vi.fn(async () => []),
	patchAsyncOperationMeta: (...args: any[]) => patchAsyncOperationMetaMock(...args),
	recordAsyncWebhookDeliveryResult: (args: any) => patchAsyncOperationMetaMock({
		workspaceId: args.workspaceId,
		kind: args.kind,
		internalId: args.internalId,
		metaPatch: args.telemetryPatch,
	}),
	discardPendingAsyncWebhookDelivery: vi.fn(async () => undefined),
	markPendingAsyncWebhookDeliveryDelivered: vi.fn(async () => undefined),
	releaseAsyncWebhookDeliveryClaim: (...args: any[]) => releaseAsyncWebhookDeliveryClaimMock(...args),
}));

vi.mock("@core/video-public", () => ({
	buildVideoContentUrl: (_baseUrl: string, id: string, index: number) =>
		`https://gateway.test/v1/videos/${id}/content/${index}`,
	buildVideoPollingUrl: (_baseUrl: string, id: string) =>
		`https://gateway.test/v1/videos/${id}`,
	issueSignedVideoDownloadUrl: vi.fn(async () => null),
	resolveGatewayPublicBaseUrl: () => "https://gateway.test",
	toPublicVideoProviderId: (provider: string | null | undefined) => provider ?? null,
	toPublicVideoStatus: (status: string | null | undefined) => status ?? "pending",
}));

vi.mock("@core/webhook-endpoints", async (importOriginal) => ({
	buildWebhookSignatureHeaders: (await importOriginal<typeof import("@core/webhook-endpoints")>()).buildWebhookSignatureHeaders,
	getWebhookEndpointSigningConfig: (...args: any[]) =>
		getWebhookEndpointSigningConfigMock(...args),
	validateWebhookEndpointUrl: (value: unknown) => {
		try {
			const url = new URL(String(value));
			return url.protocol === "https:"
				? { ok: true, url: url.toString() }
				: { ok: false, reason: "webhook_url_must_use_https" };
		} catch {
			return { ok: false, reason: "webhook_url_invalid" };
		}
	},
	validateWebhookEndpointUrlForDelivery: async (value: unknown) => {
		try {
			const url = new URL(String(value));
			return url.protocol === "https:"
				? { ok: true, url: url.toString() }
				: { ok: false, reason: "webhook_url_must_use_https" };
		} catch {
			return { ok: false, reason: "webhook_url_invalid" };
		}
	},
}));

import {
	dispatchAsyncWebhookEvent,
	runAsyncWebhookRetriesJob,
	sendWebhookTestEvent,
} from "./async-notifications";

function batchRecord(overrides: Record<string, unknown> = {}) {
	return {
		workspaceId: "ws_1",
		kind: "batch",
		internalId: "batch_1",
		requestId: "req_1",
		sessionId: "sess_1",
		appId: "00000000-0000-4000-8000-000000000001",
		provider: "openai",
		nativeId: "batch_native_1",
		model: "openai/gpt-5.4-nano",
		status: "completed",
		billedAt: "2026-06-17T16:00:00.000Z",
		createdAt: "2026-06-17T15:59:00.000Z",
		updatedAt: "2026-06-17T16:00:00.000Z",
		meta: {
			provider: "openai",
			model: "openai/gpt-5.4-nano",
			endpoint: "/v1/responses",
			completionWindow: "24h",
			requestCounts: {
				total: 2,
				completed: 2,
				failed: 0,
			},
			costNanos: 20250,
			costUsd: 0.00002025,
			charged: true,
			billingReason: "charged",
			webhook: {
				url: "https://receiver.test/webhooks/aistats",
				secret: "whsec_test_secret",
				events: ["batch.completed", "batch.failed"],
			},
		},
		...overrides,
	};
}

async function expectedSignature(secret: string, timestamp: string, body: string) {
	const key = await crypto.subtle.importKey(
		"raw",
		new TextEncoder().encode(secret),
		{ name: "HMAC", hash: "SHA-256" },
		false,
		["sign"],
	);
	const signature = await crypto.subtle.sign(
		"HMAC",
		key,
		new TextEncoder().encode(`${timestamp}.${body}`),
	);
	return Array.from(new Uint8Array(signature))
		.map((value) => value.toString(16).padStart(2, "0"))
		.join("");
}

describe("async webhook dispatch", () => {
	beforeEach(() => {
		vi.useFakeTimers();
		vi.setSystemTime(new Date("2026-06-17T16:00:00.000Z"));
		getAsyncOperationMock.mockReset();
		listAsyncOperationsMock.mockReset();
		patchAsyncOperationMetaMock.mockReset();
		claimAsyncWebhookDeliveryMock.mockReset().mockResolvedValue(true);
		completeAsyncWebhookDeliveryMock.mockReset().mockResolvedValue(true);
		releaseAsyncWebhookDeliveryClaimMock.mockReset().mockResolvedValue(true);
		getWebhookEndpointSigningConfigMock.mockReset();
		vi.stubGlobal("fetch", vi.fn());
	});

	it("sends a signed one-shot test event through a saved endpoint", async () => {
		getWebhookEndpointSigningConfigMock.mockResolvedValue({
			id: "wh_1",
			url: "https://receiver.test/webhooks/phaseo",
			secret: "whsec_test_secret",
			events: ["batch.completed"],
		});
		vi.mocked(fetch).mockResolvedValueOnce(new Response("ok", { status: 202 }));

		const result = await sendWebhookTestEvent({ workspaceId: "ws_1", endpointId: "wh_1" });

		expect(result).toMatchObject({ ok: true, statusCode: 202 });
		expect(fetch).toHaveBeenCalledTimes(1);
		const [, init] = vi.mocked(fetch).mock.calls[0]!;
		const headers = init?.headers as Record<string, string>;
		const payload = JSON.parse(String(init?.body));
		expect(payload).toMatchObject({ type: "webhook.test", data: { endpoint_id: "wh_1", test: true } });
		expect(payload.delivery).toMatchObject({ attempt: 1, max_attempts: 1 });
		expect(headers["x-phaseo-event-type"]).toBe("webhook.test");
		expect(headers["x-phaseo-signature"]).toBe(await expectedSignature("whsec_test_secret", "1781712000", String(init?.body)));
	});

	it("builds the payload from the record refreshed after claiming delivery", async () => {
		const original = batchRecord({ status: "in_progress" });
		const fresh = batchRecord();
		getAsyncOperationMock.mockResolvedValueOnce(original).mockResolvedValue(fresh);
		vi.mocked(fetch).mockResolvedValueOnce(new Response("accepted", { status: 200 }));
		await dispatchAsyncWebhookEvent({ workspaceId: "ws_1", kind: "batch", internalId: "batch_1", phase: "completed", baseUrl: "https://gateway.test" });
		expect(fetch).toHaveBeenCalledTimes(1);
		const payload = JSON.parse(String(vi.mocked(fetch).mock.calls[0]?.[1]?.body));
		expect(payload.data).toMatchObject({ status: "completed", lifecycle_status: "completed", billing: { total_nanos: 20250 } });
	});

	it("preserves batch.failed delivery for expired jobs using legacy endpoint defaults", async () => {
		getAsyncOperationMock.mockResolvedValue(batchRecord({
			status: "expired",
			meta: {
				...batchRecord().meta,
				webhook: {
					url: "https://receiver.test/webhooks/aistats",
					secret: "whsec_test_secret",
					events: ["batch.completed", "batch.failed", "batch.cancelled"],
				},
			},
		}));
		vi.mocked(fetch).mockResolvedValueOnce(new Response("accepted", { status: 202 }));

		const delivered = await dispatchAsyncWebhookEvent({
			workspaceId: "ws_1",
			kind: "batch",
			internalId: "batch_1",
			phase: "expired",
			baseUrl: "https://gateway.test",
		});

		expect(delivered).toBe(true);
		const [, init] = vi.mocked(fetch).mock.calls[0]!;
		expect((init?.headers as Record<string, string>)["x-phaseo-event-type"]).toBe("batch.failed");
		expect(JSON.parse(String(init?.body))).toMatchObject({ type: "batch.failed" });
	});

	it("delivers signed batch completion webhooks and stores delivery metadata", async () => {
		getAsyncOperationMock.mockResolvedValue(batchRecord());
		vi.mocked(fetch).mockResolvedValueOnce(new Response("accepted", { status: 202 }));

		const delivered = await dispatchAsyncWebhookEvent({
			workspaceId: "ws_1",
			kind: "batch",
			internalId: "batch_1",
			phase: "completed",
			baseUrl: "https://gateway.test",
		});

		expect(delivered).toBe(true);
		expect(fetch).toHaveBeenCalledTimes(1);
		const [url, init] = vi.mocked(fetch).mock.calls[0]!;
		expect(url).toBe("https://receiver.test/webhooks/aistats");
		expect(init?.method).toBe("POST");
		expect(init?.redirect).toBe("manual");
		const headers = init?.headers as Record<string, string>;
		expect(headers["Content-Type"]).toBe("application/json");
		expect(headers["User-Agent"]).toBe("Phaseo-Async-Webhook/1.0");
		expect(headers["x-phaseo-timestamp"]).toBe("1781712000");
		expect(headers["x-phaseo-signature"]).toBe(
			await expectedSignature(
				"whsec_test_secret",
				"1781712000",
				String(init?.body),
			),
		);

		const payload = JSON.parse(String(init?.body));
		expect(payload).toMatchObject({
			id: "evt_batch_batch_1_batch_completed",
			type: "batch.completed",
			created_at: 1781712000,
			data: {
				id: "batch_1",
				object: "batch",
				kind: "batch",
				status: "completed",
				lifecycle_status: "completed",
				polling_url: "https://gateway.test/v1/batches/batch_1",
				request_counts: {
					total: 2,
					completed: 2,
					failed: 0,
				},
				billing: {
					currency: "usd",
					state: "settled",
					total_nanos: 20250,
					charged: true,
				},
			},
		});
		expect(payload.data.webhook).toMatchObject({
			url: "https://receiver.test/webhooks/aistats",
			has_secret: true,
		});

		expect(patchAsyncOperationMetaMock).toHaveBeenCalledWith({
			workspaceId: "ws_1",
			kind: "batch",
			internalId: "batch_1",
			metaPatch: expect.objectContaining({
				webhookDeliveries: {
					"batch.completed": "2026-06-17T16:00:00.000Z",
				},
				webhookRetryQueue: {},
				nextWebhookRetryAt: null,
				lastWebhookDispatchedAt: "2026-06-17T16:00:00.000Z",
			}),
		});
		expect(patchAsyncOperationMetaMock.mock.calls[0]?.[0]?.metaPatch.webhookAttempts).toEqual([
			expect.objectContaining({
				delivery_key: "batch.completed",
				event_type: "batch.completed",
				status: "delivered",
				attempt_number: 1,
				response_status: 202,
				response_body_preview: "accepted",
			}),
		]);
	});

	it("does not send when another worker owns the delivery claim", async () => {
		getAsyncOperationMock.mockResolvedValueOnce(batchRecord());
		claimAsyncWebhookDeliveryMock.mockResolvedValueOnce(false);

		await expect(dispatchAsyncWebhookEvent({
			workspaceId: "ws_1",
			kind: "batch",
			internalId: "batch_1",
			phase: "completed",
		})).resolves.toBe(false);
		expect(fetch).not.toHaveBeenCalled();
		expect(completeAsyncWebhookDeliveryMock).not.toHaveBeenCalled();
	});

	it("schedules retry metadata when the customer webhook fails", async () => {
		getAsyncOperationMock.mockResolvedValue(batchRecord());
		vi.mocked(fetch).mockResolvedValueOnce(new Response("try later", { status: 503 }));

		const delivered = await dispatchAsyncWebhookEvent({
			workspaceId: "ws_1",
			kind: "batch",
			internalId: "batch_1",
			phase: "failed",
			baseUrl: "https://gateway.test",
		});

		expect(delivered).toBe(false);
		expect(patchAsyncOperationMetaMock).toHaveBeenCalledWith({
			workspaceId: "ws_1",
			kind: "batch",
			internalId: "batch_1",
			metaPatch: expect.objectContaining({
				webhookRetryQueue: {
					"batch.failed": expect.objectContaining({
						deliveryKey: "batch.failed",
						eventType: "batch.failed",
						phase: "failed",
						attemptCount: 1,
						nextRetryAt: "2026-06-17T16:01:00.000Z",
						lastStatusCode: 503,
						lastErrorMessage: "Webhook returned HTTP 503",
						responseBodyPreview: "try later",
					}),
				},
				nextWebhookRetryAt: "2026-06-17T16:01:00.000Z",
				lastWebhookDispatchedAt: "2026-06-17T16:00:00.000Z",
			}),
		});
		expect(patchAsyncOperationMetaMock.mock.calls[0]?.[0]?.metaPatch.webhookAttempts).toEqual([
			expect.objectContaining({
				delivery_key: "batch.failed",
				event_type: "batch.failed",
				status: "scheduled_retry",
				attempt_number: 1,
				next_retry_at: "2026-06-17T16:01:00.000Z",
				response_status: 503,
			}),
		]);
	});

	it("does not follow webhook redirects", async () => {
		getAsyncOperationMock.mockResolvedValue(batchRecord());
		vi.mocked(fetch).mockResolvedValueOnce(new Response(null, {
			status: 307,
			headers: { Location: "https://127.0.0.1/internal" },
		}));
		const delivered = await dispatchAsyncWebhookEvent({
			workspaceId: "ws_1",
			kind: "batch",
			internalId: "batch_1",
			phase: "completed",
		});
		expect(delivered).toBe(false);
		expect(fetch).toHaveBeenCalledTimes(1);
		expect(patchAsyncOperationMetaMock.mock.calls[0]?.[0]?.metaPatch.webhookAttempts).toEqual([
			expect.objectContaining({ response_status: 307, error_message: "Webhook redirects are not allowed" }),
		]);
	});

	it("uses managed endpoint secrets and retries due webhook deliveries", async () => {
		// Scanned in order: video, batch, then response jobs (none).
		listAsyncOperationsMock.mockResolvedValue([]);
		listAsyncOperationsMock.mockResolvedValueOnce([]).mockResolvedValueOnce([
			batchRecord({
				meta: {
					webhook: {
						endpoint_id: "we_1",
						events: ["batch.completed"],
					},
					webhookRetryQueue: {
						"batch.completed": {
							deliveryKey: "batch.completed",
							eventType: "batch.completed",
							phase: "completed",
							attemptCount: 1,
							nextRetryAt: "2026-06-17T15:59:00.000Z",
						},
					},
				},
			}),
		]);
		getWebhookEndpointSigningConfigMock.mockResolvedValue({
			id: "we_1",
			url: "https://managed-receiver.test/webhook",
			secret: "whsec_managed",
			events: ["batch.completed"],
		});
		getAsyncOperationMock
			.mockResolvedValueOnce(
				batchRecord({
					meta: {
						webhook: {
							endpoint_id: "we_1",
							events: ["batch.completed"],
						},
						webhookRetryQueue: {
							"batch.completed": {
								deliveryKey: "batch.completed",
								eventType: "batch.completed",
								phase: "completed",
								attemptCount: 1,
								nextRetryAt: "2026-06-17T15:59:00.000Z",
							},
						},
					},
				}),
			)
			.mockImplementationOnce(async () => getAsyncOperationMock.mock.results[0].value)
			.mockResolvedValueOnce(
				batchRecord({
					meta: {
						webhookAttempts: [
							{
								delivery_key: "batch.completed",
								event_type: "batch.completed",
								status: "delivered",
								attempt_number: 2,
								max_attempts: 4,
								tried_at: "2026-06-17T16:00:00.000Z",
								delivered_at: "2026-06-17T16:00:00.000Z",
								response_status: 204,
							},
						],
					},
				}),
			);
		vi.mocked(fetch).mockResolvedValueOnce(new Response(null, { status: 204 }));

		const summary = await runAsyncWebhookRetriesJob({
			limitPerKind: 10,
			maxDeliveries: 10,
			baseUrl: "https://gateway.test",
		});

		expect(summary).toMatchObject({
			jobsScanned: 1,
			deliveriesRetried: 1,
			deliveriesSucceeded: 1,
			deliveriesStillPending: 0,
			deliveriesFailedPermanently: 0,
		});
		expect(getWebhookEndpointSigningConfigMock).toHaveBeenCalledWith({
			workspaceId: "ws_1",
			endpointId: "we_1",
		});
		const [, init] = vi.mocked(fetch).mock.calls[0]!;
		const headers = init?.headers as Record<string, string>;
		expect(headers["x-phaseo-signature"]).toBe(
			await expectedSignature(
				"whsec_managed",
				"1781712000",
				String(init?.body),
			),
		);
	});

	it("inherits managed endpoint event filters when the request does not override them", async () => {
		getAsyncOperationMock.mockResolvedValueOnce(
			batchRecord({
				meta: {
					webhook: {
						endpoint_id: "we_1",
					},
				},
			}),
		);
		getWebhookEndpointSigningConfigMock.mockResolvedValue({
			id: "we_1",
			url: "https://managed-receiver.test/webhook",
			secret: "whsec_managed",
			events: ["batch.failed"],
		});

		const delivered = await dispatchAsyncWebhookEvent({
			workspaceId: "ws_1",
			kind: "batch",
			internalId: "batch_1",
			phase: "completed",
			baseUrl: "https://gateway.test",
		});

		expect(delivered).toBe(false);
		expect(fetch).not.toHaveBeenCalled();
	});

	it("does not fall back to generic events when an endpoint only subscribes to the other job type", async () => {
		getAsyncOperationMock.mockResolvedValueOnce(
			batchRecord({ meta: { webhook: { endpoint_id: "we_video_only" } } }),
		);
		getWebhookEndpointSigningConfigMock.mockResolvedValue({
			id: "we_video_only",
			url: "https://managed-receiver.test/webhook",
			secret: "whsec_managed",
			events: ["video.completed"],
		});

		const delivered = await dispatchAsyncWebhookEvent({
			workspaceId: "ws_1",
			kind: "batch",
			internalId: "batch_1",
			phase: "completed",
			baseUrl: "https://gateway.test",
		});

		expect(delivered).toBe(false);
		expect(fetch).not.toHaveBeenCalled();
	});
});

describe("background response webhook dispatch", () => {
	function responseRecord(overrides: Record<string, unknown> = {}, meta: Record<string, unknown> = {}) {
		return {
			workspaceId: "ws_1",
			kind: "response",
			internalId: "req_resp_1",
			requestId: "req_resp_1",
			sessionId: null,
			appId: null,
			provider: "openai",
			nativeId: "resp_native_1",
			model: "openai/gpt-6.2-sol",
			status: "completed",
			billedAt: "2026-06-17T16:00:00.000Z",
			createdAt: "2026-06-17T15:00:00.000Z",
			updatedAt: "2026-06-17T16:00:00.000Z",
			meta: {
				completionWindow: "2h",
				keySource: "gateway",
				costNanos: 4_000_000,
				charged: true,
				webhook: { endpointId: "we_1", events: [] },
				...meta,
			},
			...overrides,
		};
	}

	beforeEach(() => {
		vi.useFakeTimers();
		vi.setSystemTime(new Date("2026-06-17T16:00:00.000Z"));
		getAsyncOperationMock.mockReset();
		listAsyncOperationsMock.mockReset();
		patchAsyncOperationMetaMock.mockReset();
		claimAsyncWebhookDeliveryMock.mockReset().mockResolvedValue(true);
		releaseAsyncWebhookDeliveryClaimMock.mockReset().mockResolvedValue(true);
		getWebhookEndpointSigningConfigMock.mockReset().mockResolvedValue({
			id: "we_1",
			url: "https://receiver.test/webhooks/responses",
			secret: "whsec_test_secret",
			events: ["response.completed", "response.failed", "response.cancelled", "response.status_changed", "video.completed"],
		});
		vi.stubGlobal("fetch", vi.fn());
	});

	it("sends response.completed for an incomplete response with the endpoint's events when none were given", async () => {
		getAsyncOperationMock.mockResolvedValue(responseRecord({ status: "incomplete" }));
		vi.mocked(fetch).mockResolvedValueOnce(new Response(null, { status: 204 }));

		const delivered = await dispatchAsyncWebhookEvent({
			workspaceId: "ws_1",
			kind: "response",
			internalId: "req_resp_1",
			phase: "completed",
			baseUrl: "https://gateway.test",
		});

		expect(delivered).toBe(true);
		const [url, init] = vi.mocked(fetch).mock.calls[0]!;
		expect(url).toBe("https://receiver.test/webhooks/responses");
		const headers = init?.headers as Record<string, string>;
		expect(headers["x-phaseo-event-type"]).toBe("response.completed");
		expect(headers["x-phaseo-delivery-key"]).toBe("response.completed");
		expect(headers["x-phaseo-signature"]).toBe(await expectedSignature("whsec_test_secret", "1781712000", String(init?.body)));
		const payload = JSON.parse(String(init?.body));
		expect(payload).toMatchObject({
			id: "evt_response_req_resp_1_response_completed",
			type: "response.completed",
			delivery: { key: "response.completed", attempt: 1, max_attempts: 4 },
			data: {
				id: "req_resp_1",
				object: "response",
				kind: "response",
				status: "incomplete",
				lifecycle_status: "completed",
				polling_url: "https://gateway.test/v1/responses/req_resp_1",
			},
		});
		expect(claimAsyncWebhookDeliveryMock).toHaveBeenCalledWith(expect.objectContaining({
			kind: "response",
			deliveryKey: "response.completed",
			eventType: "response.completed",
		}));
		expect(patchAsyncOperationMetaMock).toHaveBeenCalledWith(expect.objectContaining({
			kind: "response",
			metaPatch: expect.objectContaining({ webhookDeliveries: { "response.completed": "2026-06-17T16:00:00.000Z" } }),
		}));
	});

	it("sends a status change with the previous and current status", async () => {
		getAsyncOperationMock.mockResolvedValue(responseRecord({ status: "in_progress", billedAt: null }));
		vi.mocked(fetch).mockResolvedValueOnce(new Response(null, { status: 204 }));

		await dispatchAsyncWebhookEvent({
			workspaceId: "ws_1",
			kind: "response",
			internalId: "req_resp_1",
			phase: "status_changed",
			previousStatus: "queued",
			currentStatus: "in_progress",
			deliveryKey: "response.status_changed:queued:in_progress",
		});

		const payload = JSON.parse(String(vi.mocked(fetch).mock.calls[0]?.[1]?.body));
		expect(payload).toMatchObject({
			type: "response.status_changed",
			delivery: { key: "response.status_changed:queued:in_progress" },
			status_change: { previous_status: "queued", status: "in_progress" },
			data: { status: "in_progress", lifecycle_status: "running" },
		});
	});

	it("sends only the events the request subscribed to", async () => {
		getAsyncOperationMock.mockResolvedValue(responseRecord({ status: "failed" }, {
			webhook: { endpointId: "we_1", events: ["response.completed"] },
		}));

		expect(await dispatchAsyncWebhookEvent({ workspaceId: "ws_1", kind: "response", internalId: "req_resp_1", phase: "failed" })).toBe(false);
		expect(fetch).not.toHaveBeenCalled();
		expect(claimAsyncWebhookDeliveryMock).not.toHaveBeenCalled();
	});

	it("never sends an event twice", async () => {
		getAsyncOperationMock.mockResolvedValue(responseRecord({ status: "cancelled" }, {
			webhookDeliveries: { "response.cancelled": "2026-06-17T15:59:00.000Z" },
		}));

		expect(await dispatchAsyncWebhookEvent({ workspaceId: "ws_1", kind: "response", internalId: "req_resp_1", phase: "cancelled" })).toBe(false);
		expect(fetch).not.toHaveBeenCalled();
	});

	it("retries due response deliveries from the outbox scan", async () => {
		listAsyncOperationsMock.mockImplementation(async (args: any) => args.kind === "response" ? [responseRecord({}, {
			webhookRetryQueue: {
				"response.completed": {
					deliveryKey: "response.completed",
					eventType: "response.completed",
					phase: "completed",
					attemptCount: 1,
					nextRetryAt: "2026-06-17T15:59:00.000Z",
				},
			},
		})] : []);
		getAsyncOperationMock.mockImplementation(async () => (await listAsyncOperationsMock({ kind: "response" }))[0]);
		vi.mocked(fetch).mockResolvedValueOnce(new Response(null, { status: 204 }));

		const summary = await runAsyncWebhookRetriesJob({ limitPerKind: 10, maxDeliveries: 10 });

		expect(listAsyncOperationsMock).toHaveBeenCalledWith(expect.objectContaining({ kind: "response" }));
		expect(summary.deliveriesRetried).toBe(1);
		expect(JSON.parse(String(vi.mocked(fetch).mock.calls[0]?.[1]?.body))).toMatchObject({
			type: "response.completed",
			delivery: { key: "response.completed", attempt: 2 },
		});
	});
});
