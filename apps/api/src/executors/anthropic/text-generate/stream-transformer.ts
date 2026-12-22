import { isClaude56 } from "@core/claudeModelCapabilities";
import type { IRChatRequest } from "@core/ir";
import { schemaEventGate, schemaPolicy } from "./schemaPolicy";
// Purpose: Transform Anthropic streaming SSE to Responses API streaming format
// Why: Responses API expects specific event names and structure
// How: Parse Anthropic events and emit normalized Responses API events

import { toResponsesAnnotations } from "@protocols/shared/citations";
import { SseParser } from "@core/sse-parser";
import { ANTHROPIC_REASONING_FORMAT, sealEffortRecord, sealReasoningState } from "@core/reasoning-state";
import type { IREffortRecord } from "@core/ir";
import { gatewayContextManagementEntry, gatewayStopEntry, normalizeFinishReason, responsesStatusFor } from "@core/finish-reason";
import { mergeMessagesStreamUsage } from "@core/usage-normalization";

/**
 * Transform Anthropic Messages API streaming to OpenAI Responses API streaming format
 *
 * Anthropic events:
 * - message_start: Contains message metadata
 * - content_block_start: Start of content block (text, thinking, tool_use)
 * - content_block_delta: Incremental content updates
 * - content_block_stop: End of content block
 * - message_delta: Usage and stop reason updates
 * - message_stop: End of message
 *
 * Responses API events:
 * - response.created: Initial response metadata
 * - response.output_text.delta: Text content deltas
 * - response.reasoning_text.delta: Thinking/reasoning deltas
 * - response.function_call_arguments.delta: Tool call argument deltas
 * - response.completed: Final response with usage
 */
/**
 * Authoritative usage and stop reason observed on an Anthropic Messages stream.
 * Executors read it from their usage finalizer instead of tee()-ing the
 * upstream body into a second, rarely read branch that would buffer the whole
 * response in Worker memory.
 */
export type AnthropicStreamAccounting = {
	observe(payload: any): void;
	snapshot(): { usage: Record<string, unknown>; stopReason: string | null };
};

export function createAnthropicStreamAccounting(): AnthropicStreamAccounting {
	let usage: Record<string, unknown> = {};
	let stopReason: string | null = null;
	return {
		observe(event: any) {
			const eventUsage = event?.message?.usage ?? event?.usage;
			if (eventUsage && typeof eventUsage === "object") usage = mergeMessagesStreamUsage(usage, eventUsage);
			if (typeof event?.delta?.stop_reason === "string") stopReason = event.delta.stop_reason;
			if (typeof event?.message?.stop_reason === "string") stopReason = event.message.stop_reason;
		},
		snapshot: () => ({ usage: { ...usage }, stopReason }),
	};
}

// Preserve Claude-native signatures, server tools and terminal stop reasons.
// Dropped schema attempts leave gaps, so renumber the surviving block indices.
export function createClaude56MessagesStream(accounting: AnthropicStreamAccounting, model: string, request: IRChatRequest) {
	const parser = new SseParser();
	const gate = schemaEventGate(schemaPolicy(model, request));
	const encoder = new TextEncoder();
	const indices = new Map<number, number>();
	let ended = false;
	function emit(frames: ReturnType<SseParser["pushBytes"]>, controller: TransformStreamDefaultController<Uint8Array>) {
		for (const frame of frames) {
			if (!frame.data || frame.data === "[DONE]" || ended) continue;
			const payload = JSON.parse(frame.data);
			accounting.observe(payload);
			for (const event of gate(payload)) {
				if (event.type === "content_block_start") indices.set(event.index, indices.size);
				if (event.type === "message_stop" || event.type === "error") ended = true;
				const data = indices.has(event.index) ? { ...event, index: indices.get(event.index) } : event;
				controller.enqueue(encoder.encode("event: " + event.type + "\ndata: " + JSON.stringify(data) + "\n\n"));
			}
		}
	}
	return new TransformStream<Uint8Array, Uint8Array>({
		transform(chunk, controller) { emit(parser.pushBytes(chunk), controller); },
		flush(controller) {
			emit(parser.flush(), controller);
			if (!ended) throw new Error("anthropic_stream_missing_completion");
		},
	});
}

// Preserve signed thinking blocks on the native Messages surface while observing
// usage on the same stream. No extra reader or buffered accounting branch.
export function createAnthropicPassthroughStreamTransformer(accounting: AnthropicStreamAccounting): TransformStream<Uint8Array, Uint8Array> {
	const parser = new SseParser();
	const observe = (frames: ReturnType<SseParser["pushBytes"]>) => {
		for (const frame of frames) {
			try { accounting.observe(JSON.parse(frame.data)); } catch { /* Ignore non-JSON keepalives. */ }
		}
	};
	return new TransformStream({
		transform(chunk, controller) { observe(parser.pushBytes(chunk)); controller.enqueue(chunk); },
		flush() { observe(parser.flush()); },
	});
}

/**
 * Anthropic Messages usage semantics for normalizeTextUsageForPricing: `input_tokens`
 * excludes cache reads and cache writes, which are billed on top.
 */
export const ANTHROPIC_CACHE_USAGE_SEMANTICS = {
	cachedReadTokensAreSubsetOfInput: false,
	cachedWriteTokensAreSubsetOfInput: false,
} as const;

function finiteCount(value: unknown): number | undefined {
	return typeof value === "number" && Number.isFinite(value) ? Math.max(0, value) : undefined;
}

/**
 * Convert Anthropic Messages usage to OpenAI Responses usage.
 *
 * Anthropic's `input_tokens` excludes cache reads and writes. OpenAI counts both inside
 * `input_tokens`, with reads under `input_tokens_details.cached_tokens` and writes under
 * `input_tokens_details.cache_write_tokens`. The 5-minute and 1-hour write split is kept
 * so the after-stage bills each TTL at its own rate.
 */
export function anthropicUsageToResponsesUsage(usage: any): Record<string, unknown> | undefined {
	if (!usage || typeof usage !== "object") return undefined;
	const uncachedInput = finiteCount(usage.input_tokens) ?? 0;
	const output = finiteCount(usage.output_tokens) ?? 0;
	const read = finiteCount(usage.cache_read_input_tokens);
	const write5m = finiteCount(usage.cache_creation?.ephemeral_5m_input_tokens);
	const write1h = finiteCount(usage.cache_creation?.ephemeral_1h_input_tokens);
	const write = finiteCount(usage.cache_creation_input_tokens) ??
		(write5m !== undefined || write1h !== undefined ? (write5m ?? 0) + (write1h ?? 0) : undefined);
	const input = uncachedInput + (read ?? 0) + (write ?? 0);
	const inputDetails: Record<string, number> = {};
	if (read !== undefined) inputDetails.cached_tokens = read;
	if (write !== undefined) inputDetails.cache_write_tokens = write;
	return {
		input_tokens: input,
		output_tokens: output,
		total_tokens: input + output,
		...(Object.keys(inputDetails).length ? { input_tokens_details: inputDetails } : {}),
		...(write5m !== undefined ? { cached_write_text_tokens_5m: write5m } : {}),
		...(write1h !== undefined ? { cached_write_text_tokens_1h: write1h } : {}),
	};
}

export function createAnthropicToResponsesStreamTransformer(
	requestId: string,
	model: string,
	options?: {
		request?: IRChatRequest;
		accounting?: AnthropicStreamAccounting;
		providerId?: string;
		/**
		 * Carry the `context_management` result from the final message_delta on the
		 * terminal response, for the Messages adapter. Only Messages clients get it.
		 */
		keepContextManagement?: boolean;
		/**
		 * The effort this reply ran at. It goes out as a final reasoning item with a
		 * sealed record, which the client sends back so the next request can keep
		 * Claude's cached prefix when the effort changes (core/claudePerMessageEffort.ts).
		 */
		effortRecord?: IREffortRecord;
	},
): TransformStream<Uint8Array, Uint8Array> {
	const gate = schemaEventGate(schemaPolicy(model, options?.request));
	const accounting = options?.accounting;
	const providerId = options?.providerId;
	const keepContextManagement = options?.keepContextManagement === true;
	const parser = new SseParser();
	const encoder = new TextEncoder();

	// Track state for building output items
	let messageId: string | null = null;
	let createdAt: number = Math.floor(Date.now() / 1000);
	let usage: any = null;
	let stopReason: string | null = null;
	let stopSequence: string | null = null;
	let contextManagement: unknown = null;

	// Track content blocks by index
	const contentBlocks: Map<number, {
		type: string;
		id?: string;
		outputIndex: number;
		itemId: string;
		text?: string;
		signature?: string;
		data?: string;
		name?: string;
		input?: string;
		citations?: any[];
	}> = new Map();
	// Claude cites a whole text block, so a URL citation spans the block's text.
	const blockAnnotations = (block: { text?: string; citations?: any[] }) =>
		toResponsesAnnotations(block.citations).map((annotation) =>
			annotation.type === "url_citation"
				? { ...annotation, start_index: 0, end_index: (block.text || "").length }
				: annotation);

	// A reasoning item for a thinking or redacted_thinking block. The signature
	// (or redacted data) is sealed with its origin so the client can send it
	// back and the gateway replays it only to Claude.
	const buildReasoningItem = (block: { type: string; itemId: string; text?: string; signature?: string; data?: string; afterCallId?: string; textOffset?: number }) => {
		const redacted = block.type === "redacted_thinking";
		const value = redacted ? block.data : block.signature;
		return {
			type: "reasoning",
			id: block.itemId,
			status: "completed",
			summary: [],
			content: redacted ? [] : [{
				type: "reasoning_text",
				text: block.text || "",
			}],
			...(value
				? {
					encrypted_content: sealReasoningState({
						format: ANTHROPIC_REASONING_FORMAT,
						kind: redacted ? "redacted" : "signature",
						value,
						model,
						...(providerId ? { provider: providerId } : {}),
						...(block.afterCallId ? { afterCallId: block.afterCallId } : {}),
						...(block.textOffset ? { textOffset: block.textOffset } : {}),
					}),
				}
				: {}),
		};
	};

	let outputCounter = 0;
	// The latest client tool call in this reply, for anchoring later thinking blocks.
	let lastToolUseId: string | undefined;
	// Characters of text in this reply so far, for thinking written after text.
	let textChars = 0;
	let createdEmitted = false;
	let terminal = false;

	const emitEvent = (
		controller: TransformStreamDefaultController<Uint8Array>,
		eventName: string,
		payload: any,
	) => {
		controller.enqueue(encoder.encode(`event: ${eventName}\ndata: ${JSON.stringify(payload)}\n\n`));
	};

	// A citation goes out as Claude sent it, document citations included: the
	// Messages surface returns it unchanged, the Chat encoder keeps its URL, and
	// Responses clients get the url_citation form at the client boundary
	// (pipeline/after/responses-stream-normaliser.ts).
	const emitCitation = (
		controller: TransformStreamDefaultController<Uint8Array>,
		block: { itemId: string; outputIndex: number },
		citation: Record<string, any>,
		annotationIndex: number,
	) => {
		emitEvent(controller, "response.output_text.annotation.added", {
			item_id: block.itemId,
			output_index: block.outputIndex,
			content_index: 0,
			annotation_index: annotationIndex,
			annotation: { ...citation },
		});
	};

	function* events(chunk: Uint8Array) {
		for (const frame of parser.pushBytes(chunk)) {
			if (!frame.data || frame.data === "[DONE]") continue;
			let event: any;
			try {
				event = JSON.parse(frame.data);
			} catch {
				continue;
			}
			if (!event?.type) continue;
			accounting?.observe(event);
			yield* gate(event);
		}
	}

	return new TransformStream<Uint8Array, Uint8Array>({
		async transform(chunk, controller) {
			for (const payload of events(chunk)) {
				if (terminal) continue;
				terminal = payload.type === "message_stop" || payload.type === "error";
				if (isClaude56(model) && payload.type === "message_stop" && !stopReason) throw new Error("anthropic_stream_missing_completion");
				// Handle different Anthropic event types
				if (payload.type === "message_start") {
					const msg = payload.message;
					messageId = msg.id;
					createdAt = Math.floor(Date.now() / 1000);
					usage = msg.usage;

					// Emit response.created
					if (!createdEmitted) {
						emitEvent(controller, "response.created", {
							response: {
								id: requestId,
								object: "response",
								created_at: createdAt,
								model: model,
								status: "in_progress",
								output: [],
							},
						});
						createdEmitted = true;
					}

				} else if (payload.type === "content_block_start") {
					const index = payload.index;
					const block = payload.content_block;

					// Initialize content block tracking
					const itemId = `item_${requestId}_${index}`;
					const outputIndex = outputCounter++;

					contentBlocks.set(index, {
						type: block.type,
						id: block.id,
						outputIndex,
						itemId,
						text: block.type === "thinking" ? (block.thinking || "") : (block.text || ""),
						signature: block.signature,
						data: typeof block.data === "string" ? block.data : undefined,
						name: block.name || "",
						input: "",
						...(Array.isArray(block.citations) && block.citations.length > 0 ? { citations: [...block.citations] } : {}),
						// Thinking between tool calls records the call before it (see afterCallId).
						...((block.type === "thinking" || block.type === "redacted_thinking") && lastToolUseId ? { afterCallId: lastToolUseId } : {}),
						...((block.type === "thinking" || block.type === "redacted_thinking") && !lastToolUseId && textChars > 0 ? { textOffset: textChars } : {}),
					});
					if (block.type === "tool_use" && block.id) lastToolUseId = block.id;
					if (block.type === "text" && typeof block.text === "string") textChars += block.text.length;

					if (block.type === "thinking" || block.type === "redacted_thinking") {
						emitEvent(controller, "response.output_item.added", {
							output_index: outputIndex,
							item: { type: "reasoning", id: itemId, summary: [], content: [] },
						});
					}

					// A text block is a message item: announce it and its text part before
					// any output_text.delta, as the Responses stream documents.
					if (block.type === "text") {
						emitEvent(controller, "response.output_item.added", {
							output_index: outputIndex,
							item: { type: "message", id: itemId, status: "in_progress", role: "assistant", content: [] },
						});
						emitEvent(controller, "response.content_part.added", {
							item_id: itemId,
							output_index: outputIndex,
							content_index: 0,
							part: { type: "output_text", text: "", annotations: [] },
						});
						const startCitations = contentBlocks.get(index)?.citations ?? [];
						startCitations.forEach((citation, citationIndex) => {
							if (citation && typeof citation === "object") {
								emitCitation(controller, { itemId, outputIndex }, citation, citationIndex);
							}
						});
					}

					// For tool_use blocks, emit output_item.added for function_call
					if (block.type === "tool_use") {
						emitEvent(controller, "response.output_item.added", {
							output_index: outputIndex,
							item: {
								type: "function_call",
								id: itemId,
								call_id: block.id,
								name: block.name || "",
								arguments: "",
							},
						});
					}

				} else if (payload.type === "content_block_delta") {
					const index = payload.index;
					const delta = payload.delta;
					const block = contentBlocks.get(index);

					if (!block) {
						console.warn(`[anthropic-stream] content_block_delta for unknown index ${index}`);
						continue;
					}

					if (delta.type === "text_delta") {
						// Regular text content
						const chunk = typeof delta.text === "string" ? delta.text : "";
						block.text = (block.text || "") + chunk;
						textChars += chunk.length;
						emitEvent(controller, "response.output_text.delta", {
							delta: chunk,
							output_index: block.outputIndex,
							item_id: block.itemId,
							content_index: 0,
						});

					} else if (delta.type === "thinking_delta") {
						// Thinking/reasoning content
						const chunk = typeof delta.thinking === "string" ? delta.thinking : "";
						block.text = (block.text || "") + chunk;
						emitEvent(controller, "response.reasoning_text.delta", {
							delta: chunk,
							output_index: block.outputIndex,
							item_id: block.itemId,
						});

					} else if (delta.type === "citations_delta" && delta.citation && typeof delta.citation === "object") {
						block.citations = [...(block.citations ?? []), delta.citation];
						emitCitation(controller, block, delta.citation, block.citations.length - 1);

					} else if (delta.type === "signature_delta") {
						// Thinking signature (store for final snapshot)
						const sig = typeof delta.signature === "string" ? delta.signature : "";
						block.signature = (block.signature || "") + sig;

					} else if (delta.type === "input_json_delta") {
						// Tool call arguments (partial JSON)
						const chunk = typeof delta.partial_json === "string" ? delta.partial_json : "";
						block.input = (block.input || "") + chunk;
						emitEvent(controller, "response.function_call_arguments.delta", {
							delta: chunk,
							output_index: block.outputIndex,
							item_id: block.itemId,
							call_id: block.id,
						});
					}

				} else if (payload.type === "content_block_stop") {
					const index = payload.index;
					const block = contentBlocks.get(index);
					if (!block) continue;

					if (block.type === "thinking" || block.type === "redacted_thinking") {
						emitEvent(controller, "response.output_item.done", {
							output_index: block.outputIndex,
							item: buildReasoningItem(block),
						});
					} else if (block.type === "text") {
						const part = { type: "output_text", text: block.text || "", annotations: [] };
						emitEvent(controller, "response.output_text.done", {
							item_id: block.itemId,
							output_index: block.outputIndex,
							content_index: 0,
							text: part.text,
						});
						emitEvent(controller, "response.content_part.done", {
							item_id: block.itemId,
							output_index: block.outputIndex,
							content_index: 0,
							part,
						});
						emitEvent(controller, "response.output_item.done", {
							output_index: block.outputIndex,
							item: { type: "message", id: block.itemId, status: "completed", role: "assistant", content: [part] },
						});
					} else if (block.type === "tool_use") {
						emitEvent(controller, "response.function_call_arguments.done", {
							item_id: block.itemId,
							call_id: block.id,
							output_index: block.outputIndex,
							name: block.name || "",
							arguments: block.input || "",
						});
						emitEvent(controller, "response.output_item.done", {
							output_index: block.outputIndex,
							item: {
								type: "function_call",
								id: block.itemId,
								call_id: block.id,
								name: block.name || "",
								arguments: block.input || "",
							},
						});
					}

				} else if (payload.type === "message_delta") {
					// Update usage and stop reason
					if (payload.delta?.stop_reason) stopReason = payload.delta.stop_reason;
					if (typeof payload.delta?.stop_sequence === "string") stopSequence = payload.delta.stop_sequence;
					if (keepContextManagement && payload.context_management) contextManagement = payload.context_management;
					if (payload.usage) {
						usage = mergeMessagesStreamUsage(usage, payload.usage);
					}

				} else if (payload.type === "error") {
					// Anthropic reports a failure after the stream started (for example
					// overloaded_error) as an `error` event and sends no message_stop.
					// The partial output already reached the client as deltas.
					if (!createdEmitted) {
						// An error before message_start: open the response so the stream
						// still begins with response.created.
						createdAt = createdAt || Math.floor(Date.now() / 1000);
						emitEvent(controller, "response.created", {
							response: {
								id: requestId,
								created_at: createdAt,
								model: model,
							},
						});
						createdEmitted = true;
					}
					emitEvent(controller, "response.failed", {
						response: {
							id: requestId,
							object: "response",
							created_at: createdAt,
							model: model,
							status: "failed",
							error: {
								code: typeof payload.error?.type === "string" ? payload.error.type : "api_error",
								message: typeof payload.error?.message === "string" ? payload.error.message : "stream_error",
							},
							output: [],
							usage: anthropicUsageToResponsesUsage(usage),
							nativeResponseId: messageId,
						},
					});
				} else if (payload.type === "message_stop" && stopReason === "schema_enforcement_failed") {
					emitEvent(controller, "response.failed", { response: {
						id: requestId, object: "response", created_at: createdAt, model, status: "failed",
						error: { code: stopReason, message: "Claude could not satisfy the requested schema." },
						output: [], usage: anthropicUsageToResponsesUsage(usage), nativeResponseId: messageId,
					} });
				} else if (payload.type === "message_stop") {
					// Build final response object
					const outputItems: any[] = [];

					// Convert content blocks to output items
					for (const [index, block] of Array.from(contentBlocks.entries()).sort((a, b) => a[0] - b[0])) {
						if (block.type === "text") {
							outputItems.push({
								type: "message",
								id: block.itemId,
								status: "completed",
								role: "assistant",
								content: [{
									type: "output_text",
									text: block.text || "",
									annotations: blockAnnotations(block),
								}],
							});
						} else if (block.type === "thinking" || block.type === "redacted_thinking") {
							outputItems.push(buildReasoningItem(block));
						} else if (block.type === "tool_use") {
							// Parse accumulated JSON input
							let parsedInput: any = block.input;
							if (typeof block.input === "string") {
								try {
									parsedInput = JSON.parse(block.input);
								} catch {
									parsedInput = block.input;
								}
							}
							outputItems.push({
								type: "function_call",
								id: block.itemId,
								call_id: block.id,
								name: block.name,
								arguments: typeof parsedInput === "string" ? parsedInput : JSON.stringify(parsedInput),
							});
						}
					}

					if (options?.effortRecord) {
						const effortItem = {
							type: "reasoning",
							id: `rs_effort_${requestId}`,
							status: "completed",
							summary: [],
							content: [],
							encrypted_content: sealEffortRecord(options.effortRecord, { model, provider: providerId }),
						};
						const outputIndex = outputCounter++;
						emitEvent(controller, "response.output_item.added", {
							output_index: outputIndex,
							item: { type: "reasoning", id: effortItem.id, summary: [], content: [] },
						});
						emitEvent(controller, "response.output_item.done", { output_index: outputIndex, item: effortItem });
						outputItems.push(effortItem);
					}

					// Map Anthropic stop_reason to Responses API status: max_tokens and
					// refusal (a safety classifier stop) are incomplete with the documented
					// reason. stop_sequence, pause_turn and refusal also travel internally
					// for Messages clients, which can express them.
					const finish = normalizeFinishReason(stopReason);
					const { status, incompleteDetails } = responsesStatusFor(finish.finishReason);

					const responseUsage = anthropicUsageToResponsesUsage(usage);

					// One terminal event: response.incomplete for max_tokens and refusal,
					// response.completed otherwise.
					emitEvent(controller, status === "incomplete" ? "response.incomplete" : "response.completed", {
						response: {
							id: requestId,
							object: "response",
							created_at: createdAt,
							model: model,
							status,
							...(incompleteDetails ? { incomplete_details: incompleteDetails } : {}),
							...gatewayStopEntry(finish.finishDetail, stopSequence),
							...gatewayContextManagementEntry(contextManagement),
							output: outputItems,
							usage: responseUsage,
							nativeResponseId: messageId,
						},
					});
				}
			}
		},

		flush() {
			if (isClaude56(model) && !terminal) throw new Error("anthropic_stream_missing_completion");
			// A trailing frame without its blank line is not emitted downstream
			// (all complete events have been processed), but it still counts for
			// usage accounting, matching the former tee()-based collector.
			if (!accounting) return;
			for (const frame of parser.flush()) {
				const data = frame.data.trim();
				if (!data || data === "[DONE]") continue;
				try {
					accounting.observe(JSON.parse(data));
				} catch {
					// ignore malformed trailing data
				}
			}
		},
	});
}
