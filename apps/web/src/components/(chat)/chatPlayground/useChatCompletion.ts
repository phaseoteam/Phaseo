// Hook that sends one Chat completion request and streams the reply into its thread.
import { useCallback } from "react";
import type { ChatSendPayload } from "@/components/(chat)/ChatConversation";
import type { ChatRequestErrorDetails } from "@/components/(chat)/ChatRequestErrorNotice";
import {
	appendImagesToText,
	extractResponseImages,
	extractResponseText,
} from "@/components/(chat)/chatPayload";
import { loadOpenUILibrary } from "@/components/(chat)/openui/loadOpenUI";
import { prepareAttachments } from "@/components/(chat)/playground/attachment-utils";
import {
	APP_HEADERS,
	extractTotalCostUsd,
	formatOrgLabel,
	generateId,
	getOrgId,
	nowIso,
	type ChatApiTarget,
	type PersonalizationSettings,
} from "@/components/(chat)/playground/chat-playground-core";
import { markChatPerformance } from "@/components/(chat)/playground/chat-performance";
import {
	createChatStreamTextError,
	parseChatErrorResponse,
	parseChatStreamErrorFrame,
	type ChatErrorPayload,
} from "@/components/(chat)/playground/chat-request-errors";
import { showChatCompletionNotification } from "@/lib/chat/completionNotifications";
import type { GatewaySupportedModel } from "@/lib/fetchers/gateway/getGatewaySupportedModelIds";
import type { ChatMessage, ChatThread } from "@/lib/indexeddb/chats";
import { fetchChatWebApi } from "@/lib/web-api/client";
import { requestMcpApproval } from "@/lib/chat/mcpApprovalStore";
import {
	applyAlwaysAllow,
	buildMcpConnectionTools,
	buildMcpContinuationInput,
	pendingMcpApprovals,
	replaceMcpTools,
	type ChatMcpSettings,
	type McpApprovalDecision,
	type McpReplyRound,
} from "@/lib/chat/mcpConnections";
import { buildChatCompletionRequest } from "./buildChatCompletionRequest";
import type { ChatModelCatalog, SetState } from "./chatPlaygroundTypes";
import {
	applyChatStreamFrame,
	buildChatRequestErrorDetails,
	buildNonStreamAssistantContent,
	extractChatPayloadMeta,
	normalizeChatServiceTier,
	parseChatSseFrame,
	rebuildReasoningSummaryText,
	resolveMetaProviderId,
	resolvePayloadProviderId,
	resolvePayloadServiceTier,
} from "./chatResponseReaders";
import {
	buildClientDatetimeToolResults,
	fetchChatDatetimeContinuation,
	getDefaultDatetimeTimezones,
} from "./chatServerToolResults";
import { createChatStreamToolTrace } from "./chatStreamToolTrace";
import type { AssistantVariantUpdaters } from "./useAssistantVariantUpdaters";

/** Approval exchanges one answer may go through before Chat stops asking. */
const MAX_MCP_APPROVAL_ROUNDS = 8;

/** The connections a thread's requests use: usable handles and the thread's saved choices. */
export type ResolveChatMcp = (thread: ChatThread) => { handles: string[]; settings?: ChatMcpSettings } | null;

type UseChatCompletionOptions = AssistantVariantUpdaters & {
	/** Connections for the request, or null when Connections are off. */
	resolveMcp?: ResolveChatMcp;
	apiTarget: ChatApiTarget;
	baseUrl: string;
	isUnified: boolean;
	personalization: PersonalizationSettings;
	shouldDebug: boolean;
	models: GatewaySupportedModel[];
	catalog: ChatModelCatalog;
	temporaryMode: boolean;
	updateThreadState: (nextThread: ChatThread, persist?: boolean) => Promise<void>;
	setError: SetState<string | null>;
	setRequestError: SetState<ChatRequestErrorDetails | null>;
	setIsSending: SetState<boolean>;
};

export function useChatCompletion({
	apiTarget,
	baseUrl,
	isUnified,
	personalization,
	shouldDebug,
	models,
	catalog,
	temporaryMode,
	appendAssistantVariant,
	updateAssistantVariant,
	updateThreadState,
	setError,
	setRequestError,
	setIsSending,
	resolveMcp,
}: UseChatCompletionOptions) {
	const {
		isProviderSupportedForModel,
		resolveRequestModelIdForProvider,
		orgNameById,
	} = catalog;
	const executeCompletion = useCallback(
		async (
			thread: ChatThread,
			contextMessages: ChatMessage[],
			targetAssistantId?: string,
			sendPayload?: ChatSendPayload,
			compareGroupId?: string,
			requestModelId?: string,
			manageSendingState = true,
		) => {
			const preparedAttachments =
				sendPayload?.attachments?.length
					? await prepareAttachments(sendPayload.attachments)
					: [];
			const {
				selectedModelId,
				compareMeta,
				base,
				endpoint,
				effectiveProviderId,
				streamEnabled,
				input,
				requestBody,
				requestUsesGatewayDatetimeServerTool,
				requestServerToolInputs,
				requestedServiceTier,
			} = buildChatCompletionRequest({
				thread,
				contextMessages,
				sendPayload,
				preparedAttachments,
				compareGroupId,
				requestModelId,
				personalization,
				apiTarget,
				baseUrl,
				models,
				isUnified,
				isProviderSupportedForModel,
				resolveRequestModelIdForProvider,
				mcpTools: (() => {
					const mcp = resolveMcp?.(thread);
					return mcp ? buildMcpConnectionTools(mcp.handles, mcp.settings) : [];
				})(),
			});

			setError(null);
			setRequestError(null);
			if (manageSendingState) {
				setIsSending(true);
			}

			const performanceRunId = sendPayload?.performanceRunId;
			const requestStartedAt = performance.now();
			let responseHeadersAt: number | null = null;
			let firstTokenAt: number | null = null;
			let finalUsage: Record<string, unknown> | null = null;
			let finalMeta: Record<string, unknown> | null = null;
			let finalServiceTier: string | null =
				normalizeChatServiceTier(requestedServiceTier) ?? "standard";
			let finalProviderId: string | null =
				effectiveProviderId && effectiveProviderId !== "auto"
					? effectiveProviderId
					: null;
			let latestThread = thread;
			const assistantId = targetAssistantId ?? generateId();
			let streamingMessageId = assistantId;
			let variantIndex = 0;
			let assistantContent = "";
			let placeholderReady = false;

			const extractPayloadMeta = (payload: any) =>
				extractChatPayloadMeta(payload, endpoint);

			if (targetAssistantId) {
				const initialVariant = {
					id: generateId(),
					content: "Generating...",
					createdAt: nowIso(),
					meta: compareMeta ?? undefined,
				};
				const result = appendAssistantVariant(
					latestThread,
					targetAssistantId,
					initialVariant,
				);
				latestThread = result.nextThread;
				variantIndex = result.variantIndex;
				assistantContent = streamEnabled ? "" : initialVariant.content;
				streamingMessageId = targetAssistantId;
				placeholderReady = true;
				void updateThreadState(latestThread, false);
			} else {
				const orgId = getOrgId(selectedModelId);
				const createdAt = nowIso();
				const assistantMessage: ChatMessage = {
					id: assistantId,
					role: "assistant",
					content: "Generating...",
					createdAt,
					modelId: selectedModelId,
					providerId: effectiveProviderId,
					providerName:
						orgNameById[orgId] ?? formatOrgLabel(orgId),
					variants: [
						{
							id: assistantId,
							content: "Generating...",
							createdAt,
							meta: compareMeta ?? undefined,
						},
					],
					activeVariantIndex: 0,
					meta: compareMeta ?? undefined,
				};
				latestThread = {
					...thread,
					messages: [...thread.messages, assistantMessage],
					updatedAt: nowIso(),
				};
				placeholderReady = true;
				void updateThreadState(latestThread, false);
			}

			const buildClientMeta = (endAt: number) => {
				const firstResponseAt = firstTokenAt ?? responseHeadersAt ?? endAt;
				const latencyMs = Math.max(0, firstResponseAt - requestStartedAt);
				const generationMs = Math.max(0, endAt - firstResponseAt);
				const endToEndMs = Math.max(0, endAt - requestStartedAt);
				return {
					latencyMs,
					generationMs,
					endToEndMs,
				};
			};

			const mergeMeta = (
				clientMeta: Record<string, unknown>,
			): Record<string, unknown> => {
				const providerId =
					finalProviderId ??
					resolveMetaProviderId(finalMeta) ??
					(effectiveProviderId && effectiveProviderId !== "auto"
						? effectiveProviderId
						: null);
				return {
					...(compareMeta ?? {}),
					...(finalMeta ?? {}),
					...(providerId ? { provider: providerId } : {}),
					...(finalServiceTier
						? { service_tier: finalServiceTier }
						: {}),
					client: clientMeta,
				};
			};

			try {
				if (thread.settings.interactiveAnswers) {
					const interactivePrompt = (await loadOpenUILibrary()).getOpenUIPrompt();
					const systemMessage = input.find((message) => message.role === "system");
					if (systemMessage && typeof systemMessage.content === "string") {
						systemMessage.content += `\n\n${interactivePrompt}`;
					} else {
						input.unshift({ role: "system", content: interactivePrompt });
					}
				}
				markChatPerformance(performanceRunId, "request-dispatch");
				const response = await fetchChatWebApi("/api/chat/text", {
					method: "POST",
					headers: {
						"Content-Type": "application/json",
					},
					body: JSON.stringify({
						baseUrl: base,
						requestBody,
						appHeaders: APP_HEADERS,
						debug: shouldDebug,
					}),
				});
				responseHeadersAt = performance.now();
				markChatPerformance(performanceRunId, "response-headers");
				// eslint-disable-next-line no-console
				console.log(
					"[chat] response",
					response.status,
					response.statusText,
				);

				if (!response.ok) {
					throw await parseChatErrorResponse(response);
				}

				if (!streamEnabled || !response.body) {
					const contentType = response.headers.get("content-type") ?? "";
					let data: any = null;
					if (contentType.includes("application/json")) {
						data = await response.json();
					} else if (contentType.startsWith("text/")) {
						const textPayload = await response.text();
						data = { output_text: textPayload };
					} else {
						const blob = await response.blob();
						const objectUrl = URL.createObjectURL(blob);
						assistantContent = `[Open result](${objectUrl})`;
					}
					markChatPerformance(performanceRunId, "stream-first-frame");

					if (data) {
						const reply = extractResponseText(data);
						const images = extractResponseImages(data);
						finalUsage =
							data?.usage ??
							data?.response?.usage ??
							data?.response?.output?.usage ??
							null;
						finalMeta = extractPayloadMeta(data);
						finalServiceTier =
							resolvePayloadServiceTier(data) ?? finalServiceTier;
						finalProviderId =
							resolvePayloadProviderId(data) ?? finalProviderId;
						const clientMeta = buildClientMeta(performance.now());
						const mergedMeta = mergeMeta(clientMeta);
						assistantContent = buildNonStreamAssistantContent(data, mergedMeta, {
							endpoint,
							reply,
							images,
							finalUsage,
							requestServerToolInputs,
						});
						markChatPerformance(performanceRunId, "stream-first-token");
						if (shouldDebug) {
							// eslint-disable-next-line no-console
							console.log("[chat] non-stream final usage/meta", {
								usage: finalUsage,
								meta: mergedMeta,
								endpoint,
							});
						}
						if (placeholderReady) {
							latestThread = updateAssistantVariant(
								latestThread,
								assistantId,
								variantIndex,
								assistantContent,
								finalUsage,
								mergedMeta,
								finalProviderId,
							);
							await updateThreadState(latestThread, !temporaryMode);
							markChatPerformance(performanceRunId, "stream-complete");
							return;
						}
						markChatPerformance(performanceRunId, "stream-complete");
						return;
					}
					if (shouldDebug) {
						// eslint-disable-next-line no-console
						console.log("[chat] non-stream final usage/meta", {
							usage: finalUsage,
							meta: finalMeta,
						});
					}
					if (placeholderReady) {
						latestThread = updateAssistantVariant(
							latestThread,
							assistantId,
							variantIndex,
							assistantContent,
							finalUsage,
							mergeMeta(buildClientMeta(performance.now())),
							finalProviderId,
						);
						await updateThreadState(latestThread, !temporaryMode);
						markChatPerformance(performanceRunId, "stream-complete");
						return;
					}
					markChatPerformance(performanceRunId, "stream-complete");
					return;
				}

				let buffer = "";
				const trace = createChatStreamToolTrace(
					requestServerToolInputs,
					requestUsesGatewayDatetimeServerTool,
				);
				const {
					streamToolCalls,
					upsertStreamToolCall,
					getStreamToolCalls,
					upsertReasoningTrace,
					upsertResponseTrace,
					getTraceEvents,
					getPendingClientDatetimeToolCalls,
				} = trace;

				if (!placeholderReady && targetAssistantId) {
					const initialVariant = {
						id: generateId(),
						content: "",
						createdAt: nowIso(),
						meta: compareMeta ?? undefined,
					};
					const result = appendAssistantVariant(
						latestThread,
						targetAssistantId,
						initialVariant,
					);
					latestThread = result.nextThread;
					variantIndex = result.variantIndex;
					streamingMessageId = targetAssistantId;
					await updateThreadState(latestThread, false);
				} else if (!placeholderReady) {
					const orgId = getOrgId(selectedModelId);
					const assistantMessage: ChatMessage = {
						id: assistantId,
						role: "assistant",
						content: "",
						createdAt: nowIso(),
						modelId: selectedModelId,
						providerId: effectiveProviderId,
						providerName:
							orgNameById[orgId] ?? formatOrgLabel(orgId),
						variants: [
							{
								id: assistantId,
								content: "",
								createdAt: nowIso(),
								meta: compareMeta ?? undefined,
							},
						],
						activeVariantIndex: 0,
						meta: compareMeta ?? undefined,
					};
					latestThread = {
						...thread,
						messages: [...thread.messages, assistantMessage],
						updatedAt: nowIso(),
					};
					await updateThreadState(latestThread, false);
				}

				let reader = response.body.getReader();
				// Text of earlier replies in an approval exchange; assistantContent is the current reply's.
				let contentPrefix = "";
				const visibleContent = () =>
					contentPrefix && assistantContent
						? `${contentPrefix}\n\n${assistantContent}`
						: contentPrefix || assistantContent;
				const decoder = new TextDecoder();
				const streamFrameDelayMs = 50;
				let flushTimer: number | null = null;
				let pendingMetaPartial: Record<string, unknown> | undefined;
				let lastFlushAt = 0;
				let flushPromise = Promise.resolve();
				const scheduleUpdate = (
					metaPartial?: Record<string, unknown>,
				) => {
					if (metaPartial) {
						pendingMetaPartial = metaPartial;
					}
					if (flushTimer != null) return;
					const now = performance.now();
					const elapsed = now - lastFlushAt;
					const delay =
						elapsed >= streamFrameDelayMs
							? 0
							: streamFrameDelayMs - elapsed;
					flushTimer = window.setTimeout(() => {
						flushTimer = null;
						lastFlushAt = performance.now();
						const meta = pendingMetaPartial;
						pendingMetaPartial = undefined;
						flushPromise = flushPromise.then(async () => {
							latestThread = updateAssistantVariant(
								latestThread,
								assistantId,
								variantIndex,
								visibleContent(),
								undefined,
								meta,
								finalProviderId,
							);
							await updateThreadState(latestThread, false);
						});
					}, delay);
				};
				const flushPendingStreamUpdate = async () => {
					if (flushTimer != null) {
						window.clearTimeout(flushTimer);
						flushTimer = null;
						lastFlushAt = performance.now();
						const meta = pendingMetaPartial;
						pendingMetaPartial = undefined;
						flushPromise = flushPromise.then(async () => {
							latestThread = updateAssistantVariant(
								latestThread,
								assistantId,
								variantIndex,
								visibleContent(),
								undefined,
								meta,
								finalProviderId,
							);
							await updateThreadState(latestThread, false);
						});
					}
					await flushPromise;
				};
				const throwStreamError = async (
					streamError: ChatErrorPayload,
				): Promise<never> => {
					if (flushTimer != null) {
						window.clearTimeout(flushTimer);
						flushTimer = null;
						pendingMetaPartial = undefined;
					}
					await flushPromise;
					throw streamError;
				};
				let reasoningContent = "";
				const reasoningSummaries: Record<number, string> = {};
				const buildStreamingMetaPartial = () => {
					const toolCalls = getStreamToolCalls();
					const traceEvents = getTraceEvents();
					if (
						!reasoningContent &&
						toolCalls.length === 0 &&
						traceEvents.length === 0
					) {
						return undefined;
					}
					return {
						...(compareMeta ?? {}),
						...(finalMeta ?? {}),
						...(finalServiceTier
							? { service_tier: finalServiceTier }
							: {}),
						...(reasoningContent
							? { reasoning_text: reasoningContent }
							: {}),
						...(toolCalls.length ? { tool_calls: toolCalls } : {}),
						...(traceEvents.length
							? { trace_events: traceEvents }
							: {}),
					};
				};

				const readStream = async () => {
				while (true) {
					const { value, done } = await reader.read();
					if (done) break;
					markChatPerformance(performanceRunId, "stream-first-frame");
					buffer += decoder.decode(value, { stream: true });
					const frames = buffer.split(/\r?\n\r?\n/);
					buffer = frames.pop() ?? "";
					for (const frame of frames) {
						if (!firstTokenAt) {
							firstTokenAt = performance.now();
						}
						const { frameEventType, data } = parseChatSseFrame(frame);
						if (!data || data === "[DONE]") continue;
						let parsed: any;
						try {
							parsed = JSON.parse(data);
						} catch {
							if (frameEventType === "error") {
								await throwStreamError(
									createChatStreamTextError(data, {
										frame_event_type: frameEventType,
										data,
									}),
								);
							}
							continue;
						}
						const streamError = parseChatStreamErrorFrame(
							parsed,
							frameEventType,
						);
						if (streamError) {
							await throwStreamError(streamError);
						}
						try {
								if (parsed?.usage || parsed?.response?.usage) {
									finalUsage =
										parsed?.usage ??
										parsed?.response?.usage ??
										null;
									if (shouldDebug) {
										// eslint-disable-next-line no-console
										console.log(
											"[chat] stream usage",
											finalUsage,
										);
									}
								}
								const parsedMeta = extractPayloadMeta(parsed);
								if (parsedMeta) {
									finalMeta = {
										...(finalMeta ?? {}),
										...parsedMeta,
									};
								}
								finalServiceTier =
									resolvePayloadServiceTier(parsed) ?? finalServiceTier;
								finalProviderId =
									resolvePayloadProviderId(parsed) ??
									finalProviderId;
								const frameUpdate = applyChatStreamFrame(parsed, frameEventType, {
									trace,
									reasoningSummaries,
									assistantContent,
									reasoningContent,
								});
								if (frameUpdate.skip) continue;
								const {
									responseText,
									delta,
									reasoningDelta,
									summaryUpdated,
									toolCallUpdated,
								} = frameUpdate;
								assistantContent = frameUpdate.assistantContent;
								reasoningContent = frameUpdate.reasoningContent;
								let reasoningUpdated = false;
								if (summaryUpdated) {
									reasoningContent = rebuildReasoningSummaryText(reasoningSummaries);
									upsertReasoningTrace(reasoningContent);
									reasoningUpdated = true;
								}
								const hasSummary =
									Object.keys(reasoningSummaries).length > 0;
								if (delta) {
									if (!firstTokenAt) {
										firstTokenAt = performance.now();
									}
									markChatPerformance(
										performanceRunId,
										"stream-first-token",
									);
									assistantContent += delta;
									upsertResponseTrace(assistantContent);
									if (reasoningDelta && !hasSummary) {
										if (
											!reasoningContent.endsWith(
												reasoningDelta,
											)
										) {
											reasoningContent += reasoningDelta;
										}
										upsertReasoningTrace(reasoningContent);
									}
									scheduleUpdate(buildStreamingMetaPartial());
								} else if (reasoningDelta && !hasSummary) {
									if (!firstTokenAt) {
										firstTokenAt = performance.now();
									}
									markChatPerformance(
										performanceRunId,
										"stream-first-token",
									);
									if (
										!reasoningContent.endsWith(
											reasoningDelta,
										)
									) {
										reasoningContent += reasoningDelta;
									}
									upsertReasoningTrace(reasoningContent);
									scheduleUpdate(buildStreamingMetaPartial());
								} else if (reasoningUpdated) {
									scheduleUpdate(buildStreamingMetaPartial());
								} else if (
									responseText &&
									responseText !== assistantContent
								) {
									if (!firstTokenAt) {
										firstTokenAt = performance.now();
									}
									markChatPerformance(
										performanceRunId,
										"stream-first-token",
									);
									assistantContent = responseText;
									upsertResponseTrace(assistantContent);
									scheduleUpdate(buildStreamingMetaPartial());
								} else if (toolCallUpdated) {
									scheduleUpdate(buildStreamingMetaPartial());
								}
						} catch (error) {
							if (error instanceof SyntaxError) continue;
							throw error;
						}
					}
				}
				};
				await readStream();

				const pendingClientDatetimeToolCalls =
					getPendingClientDatetimeToolCalls();
				if (pendingClientDatetimeToolCalls.length > 0) {
					const toolResults = buildClientDatetimeToolResults(
						pendingClientDatetimeToolCalls,
						getDefaultDatetimeTimezones(),
					);
					if (toolResults) {
						for (const result of toolResults) {
							const toolCall = streamToolCalls.get(result.toolCallId);
							if (!toolCall) continue;
							upsertStreamToolCall({
								...toolCall,
								output: result.content,
								status: "completed",
							});
						}
						scheduleUpdate(buildStreamingMetaPartial());
						const continuationData = await fetchChatDatetimeContinuation({
							input,
							pendingClientDatetimeToolCalls,
							toolResults,
							requestBody,
							base,
							shouldDebug,
						});
						const continuationText =
							extractResponseText(continuationData);
						const continuationImages = extractResponseImages(
							continuationData,
						);
						const nextContent = appendImagesToText(
							continuationText,
							continuationImages,
						);
						if (nextContent) {
							assistantContent = nextContent;
							upsertResponseTrace(assistantContent);
						}
						finalUsage =
							continuationData?.usage ??
							continuationData?.response?.usage ??
							finalUsage;
						finalMeta =
							extractPayloadMeta(continuationData) ?? finalMeta;
						finalServiceTier =
							resolvePayloadServiceTier(continuationData) ??
							finalServiceTier;
						finalProviderId =
							resolvePayloadProviderId(continuationData) ??
							finalProviderId;
					}
				}

				// Connections: calls the gateway handed back wait for the person's approval here, then the
				// answer goes back and the rest of the reply streams into this message (lib/chat/mcpConnections).
				const mcp = resolveMcp?.(thread) ?? null;
				if (mcp && mcp.handles.length > 0) {
					const rounds: McpReplyRound[] = [];
					const decisions = new Map<string, McpApprovalDecision>();
					const seenCallIds = new Set<string>();
					const takeRound = () => {
						const callIds = getStreamToolCalls().map((call) => call.id).filter((id) => !seenCallIds.has(id));
						for (const id of callIds) seenCallIds.add(id);
						rounds.push({ text: assistantContent, callIds });
					};
					takeRound();
					let mcpSettings = mcp.settings;
					for (let round = 0; round < MAX_MCP_APPROVAL_ROUNDS; round += 1) {
						const waiting = pendingMcpApprovals(getStreamToolCalls(), mcp.handles).filter((call) => !decisions.has(call.id));
						if (waiting.length === 0) break;
						scheduleUpdate(buildStreamingMetaPartial());
						await flushPendingStreamUpdate();
						const answers = await requestMcpApproval(streamingMessageId, waiting);
						for (const answer of answers) decisions.set(answer.callId, answer);
						const nextSettings = applyAlwaysAllow(mcpSettings, waiting, answers, mcp.handles);
						if (nextSettings !== mcpSettings && nextSettings) {
							mcpSettings = nextSettings;
							latestThread = { ...latestThread, settings: { ...latestThread.settings, mcpConnections: nextSettings } };
						}
						for (const call of waiting) {
							if (decisions.get(call.id)?.approve) upsertStreamToolCall({ ...call, status: "running" });
						}
						scheduleUpdate(buildStreamingMetaPartial());
						const continuationBody = {
							...requestBody,
							input: buildMcpContinuationInput(
								input,
								rounds,
								new Map(getStreamToolCalls().map((call) => [call.id, call])),
								decisions,
							),
							tools: replaceMcpTools(requestBody.tools, buildMcpConnectionTools(mcp.handles, mcpSettings)),
							stream: true,
						};
						const continuation = await fetchChatWebApi("/api/chat/text", {
							method: "POST",
							headers: { "Content-Type": "application/json" },
							body: JSON.stringify({
								baseUrl: base,
								requestBody: continuationBody,
								appHeaders: APP_HEADERS,
								debug: shouldDebug,
							}),
						});
						if (!continuation.ok) {
							await flushPendingStreamUpdate();
							throw await parseChatErrorResponse(continuation);
						}
						if (!continuation.body) break;
						contentPrefix = visibleContent();
						assistantContent = "";
						reader = continuation.body.getReader();
						buffer = "";
						await readStream();
						takeRound();
					}
				}

				await flushPendingStreamUpdate();

				const clientMeta = buildClientMeta(performance.now());
				const mergedMeta = mergeMeta(clientMeta);
				if (reasoningContent) {
					mergedMeta.reasoning_text = reasoningContent;
				}
				const toolCalls = getStreamToolCalls();
				if (toolCalls.length) {
					mergedMeta.tool_calls = toolCalls;
				}
				const traceEvents = getTraceEvents();
				if (traceEvents.length) {
					mergedMeta.trace_events = traceEvents;
				}
				if (!visibleContent().trim() && !reasoningContent.trim() && toolCalls.length === 0) {
					const emptyResponseError = new Error(
						"The provider returned an empty response. Please retry.",
					) as Error & { code: string };
					emptyResponseError.code = "empty_response";
					throw emptyResponseError;
				}
				const totalCostUsd = extractTotalCostUsd(finalUsage);
				if (totalCostUsd) {
					mergedMeta.total_cost_usd = totalCostUsd;
				}
				if (shouldDebug) {
					// eslint-disable-next-line no-console
					console.log("[chat] stream final usage/meta", {
						usage: finalUsage,
						meta: mergedMeta,
					});
				}
				latestThread = updateAssistantVariant(
					latestThread,
					assistantId,
					variantIndex,
					visibleContent(),
					finalUsage,
					mergedMeta,
					finalProviderId,
				);

				await updateThreadState(latestThread, !temporaryMode);
				showChatCompletionNotification();
				markChatPerformance(performanceRunId, "stream-complete");
			} catch (err) {
				markChatPerformance(performanceRunId, "request-error");
				const { message, nextRequestError } = buildChatRequestErrorDetails(err, {
					selectedModelId,
					effectiveProviderId,
					endpoint,
				});
				setError(message);
				setRequestError(nextRequestError);
				if (latestThread) {
					const errorMeta = {
						...(compareMeta ?? {}),
						...(finalMeta ?? {}),
						client: buildClientMeta(performance.now()),
						chat_request_error: nextRequestError,
					};
					const existingMessage = latestThread.messages.find(
						(m) => m.id === streamingMessageId
					);
					if (existingMessage) {
						latestThread = updateAssistantVariant(
							latestThread,
							streamingMessageId,
							variantIndex,
							message,
							undefined,
							errorMeta,
						);
					} else {
						const orgId = getOrgId(selectedModelId);
						const errorMessage: ChatMessage = {
							id: generateId(),
							role: "assistant",
							content: message,
							createdAt: nowIso(),
							modelId: selectedModelId,
							providerId: latestThread.settings.providerId,
							providerName:
								orgNameById[orgId] ?? formatOrgLabel(orgId),
							variants: [
								{
									id: generateId(),
									content: message,
									createdAt: nowIso(),
									meta: errorMeta,
								},
							],
							activeVariantIndex: 0,
							meta: errorMeta,
						};
						latestThread = {
							...latestThread,
							messages: [...latestThread.messages, errorMessage],
							updatedAt: nowIso(),
						};
					}
					await updateThreadState(latestThread, !temporaryMode);
				}
			} finally {
				if (manageSendingState) {
					setIsSending(false);
				}
				markChatPerformance(performanceRunId, "send-complete");
			}
		},
		[
			apiTarget,
			baseUrl,
			isUnified,
			personalization,
			shouldDebug,
			appendAssistantVariant,
			isProviderSupportedForModel,
			resolveRequestModelIdForProvider,
			orgNameById,
			temporaryMode,
			updateAssistantVariant,
			updateThreadState,
			resolveMcp,
			// State setters from the parent; they never change.
			setError,
			setRequestError,
			setIsSending,
		],
	);
	return executeCompletion;
}
