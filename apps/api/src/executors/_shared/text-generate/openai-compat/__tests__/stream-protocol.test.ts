import { createChatStreamTerminal } from "@pipeline/after/chat-stream-terminal";
import { describe, expect, it } from "vitest";
import { resolveStreamForProtocol } from "../index";
import { openReasoningState } from "@core/reasoning-state";
import { createAnthropicToResponsesStreamTransformer } from "../../../../anthropic/text-generate/stream-transformer";
import { consumeTextProtocolStreamToIR } from "@pipeline/surfaces/server-tools.stream";
import { hasUsableIRChatResponse } from "@pipeline/surfaces/empty-response";

function makeSseResponse(frames: Array<{ event?: string; data: any } | "[DONE]">): Response {
	const lines = frames.map((frame) => {
		if (frame === "[DONE]") {
			return "data: [DONE]\n\n";
		}
		const eventLine = frame.event ? `event: ${frame.event}\n` : "";
		return `${eventLine}data: ${JSON.stringify(frame.data)}\n\n`;
	});
	return new Response(lines.join(""), {
		headers: { "Content-Type": "text/event-stream" },
	});
}

async function readStreamText(stream: ReadableStream<Uint8Array>): Promise<string> {
	return await new Response(stream).text();
}

async function readWithTimeout<T>(reader: ReadableStreamDefaultReader<T>, message: string) {
	let timeout: ReturnType<typeof setTimeout> | undefined;
	try {
		return await Promise.race([
			reader.read(),
			new Promise<never>((_, reject) => {
				timeout = setTimeout(() => reject(new Error(message)), 100);
			}),
		]);
	} finally {
		if (timeout) clearTimeout(timeout);
	}
}

function parseSseJsonFrames(text: string): any[] {
	const out: any[] = [];
	for (const frame of text.split(/\n\n/)) {
		if (!frame.trim()) continue;
		let data = "";
		for (const line of frame.split(/\r?\n/)) {
			if (line.startsWith("data:")) {
				data += line.slice(5).trim();
			}
		}
		if (!data || data === "[DONE]") continue;
		try {
			out.push(JSON.parse(data));
		} catch {
			// Ignore non-JSON frames in tests.
		}
	}
	return out;
}

// Mirrors OpenAI SDK stream accumulation: string fields are concatenated per
// tool index, so repeated ids, names, or cumulative arguments corrupt the result.
function accumulateChatToolCalls(chunks: any[]): Array<{ index: number; id: string; type: string; name: string; arguments: string }> {
	const calls = new Map<number, { index: number; id: string; type: string; name: string; arguments: string }>();
	for (const chunk of chunks) {
		for (const call of chunk?.choices?.[0]?.delta?.tool_calls ?? []) {
			const current = calls.get(call.index) ?? { index: call.index, id: "", type: "", name: "", arguments: "" };
			if (typeof call.id === "string") current.id += call.id;
			if (typeof call.type === "string") current.type = call.type;
			if (typeof call.function?.name === "string") current.name += call.function.name;
			if (typeof call.function?.arguments === "string") current.arguments += call.function.arguments;
			calls.set(call.index, current);
		}
	}
	return [...calls.values()].sort((a, b) => a.index - b.index);
}

function baseArgs(overrides?: Record<string, any>): any {
	return {
		ir: {
			messages: [{ role: "user", content: [{ type: "text", text: "hello" }] }],
			model: "test-model",
			stream: true,
		},
		requestId: "req_stream_test",
		workspaceId: "team_test",
		providerId: "deepseek",
		endpoint: "chat.completions",
		protocol: "openai.chat.completions",
		capability: "text.generate",
		byokMeta: [],
		pricingCard: null,
		meta: {},
		...overrides,
	};
}

type ClientProtocol = "openai.chat.completions" | "openai.responses" | "anthropic.messages";

function deferredUpstream(route: "chat" | "responses") {
	const encoder = new TextEncoder();
	let release!: () => void;
	const completion = new Promise<void>((resolve) => {
		release = resolve;
	});
	const sse = (event: string | null, data: any) => encoder.encode(
		`${event ? `event: ${event}\n` : ""}data: ${JSON.stringify(data)}\n\n`,
	);
	const response = new Response(new ReadableStream<Uint8Array>({
		start(controller) {
			if (route === "responses") {
				controller.enqueue(sse("response.created", {
					response: { id: "resp_matrix", model: "test-model" },
				}));
				controller.enqueue(sse("response.output_text.delta", {
					delta: "Hello",
					output_index: 0,
					item_id: "msg_matrix",
				}));
			} else {
				controller.enqueue(sse(null, {
					id: "chat_matrix",
					object: "chat.completion.chunk",
					model: "test-model",
					choices: [{ index: 0, delta: { content: "Hello" } }],
				}));
			}
			void completion.then(() => {
				if (route === "responses") {
					controller.enqueue(sse("response.completed", {
						response: {
							id: "resp_matrix",
							object: "response",
							status: "completed",
							model: "test-model",
							output: [{
								id: "msg_matrix",
								type: "message",
								role: "assistant",
								content: [{ type: "output_text", text: "Hello" }],
							}],
							usage: { input_tokens: 1, output_tokens: 1 },
						},
					}));
				} else {
					controller.enqueue(sse(null, {
						id: "chat_matrix",
						object: "chat.completion.chunk",
						model: "test-model",
						choices: [{ index: 0, delta: {}, finish_reason: "stop" }],
						usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
					}));
					controller.enqueue(encoder.encode("data: [DONE]\n\n"));
				}
				controller.close();
			});
		},
	}), { headers: { "Content-Type": "text/event-stream" } });
	return { response, release };
}

function deferredAnthropicUpstream() {
	const encoder = new TextEncoder();
	let release!: () => void;
	const completion = new Promise<void>((resolve) => {
		release = resolve;
	});
	const event = (payload: any) => encoder.encode(`data: ${JSON.stringify(payload)}\n\n`);
	const stream = new ReadableStream<Uint8Array>({
		start(controller) {
			controller.enqueue(event({
				type: "message_start",
				message: { id: "msg_native", model: "test-model", usage: { input_tokens: 1, output_tokens: 0 } },
			}));
			controller.enqueue(event({ type: "content_block_start", index: 0, content_block: { type: "text", text: "" } }));
			controller.enqueue(event({ type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "Hello" } }));
			void completion.then(() => {
				controller.enqueue(event({ type: "content_block_stop", index: 0 }));
				controller.enqueue(event({ type: "message_delta", delta: { stop_reason: "end_turn" }, usage: { output_tokens: 1 } }));
				controller.enqueue(event({ type: "message_stop" }));
				controller.close();
			});
		},
	});
	return { stream, release };
}

async function expectTextBeforeCompletion(
	stream: ReadableStream<Uint8Array>,
	release: () => void,
	protocol: ClientProtocol,
) {
	const reader = stream.getReader();
	const decoder = new TextDecoder();
	const marker = protocol === "openai.chat.completions"
		? '"content":"Hello"'
		: protocol === "openai.responses"
			? '"delta":"Hello"'
			: '"text":"Hello"';
	let beforeCompletion = "";
	while (!beforeCompletion.includes(marker)) {
		const next = await readWithTimeout(reader, `timed out for ${protocol}`);
		if (next.done) throw new Error(`stream ended before live ${protocol} text`);
		beforeCompletion += decoder.decode(next.value, { stream: true });
	}
	release();
	while (!(await reader.read()).done) {
		// Drain completion to prove the converter closes normally.
	}
}

describe("resolveStreamForProtocol", () => {
	it("retains the original sequence of text and native items in buffered replay", async () => {
		const output = [
			{ type: "message", role: "assistant", content: [{ type: "output_text", text: "before" }] },
			{ type: "video_read_call", id: "vrc_1", call_id: "call_1", execution: "client", video_id: "clip" },
			{ type: "message", role: "assistant", content: [{ type: "output_text", text: "after" }] },
		];
		const response = makeSseResponse([{ event: "response.completed", data: { type: "response.completed", response: { id: "resp_1", object: "response", status: "completed", output } } }, "[DONE]"]);
		const stream = resolveStreamForProtocol(response, baseArgs({ endpoint: "responses", protocol: "openai.responses", providerId: "openai" }), "responses");
		const { ir } = await consumeTextProtocolStreamToIR({ protocol: "openai.responses", stream, requestId: "req_1", model: "gpt-6.3-astra", provider: "openai" });
		expect(ir.choices[0].message.responsesOutput).toEqual(output);
	});
	it("does not discard a client video read when materializing a Responses stream", async () => {
		const item = { type: "video_read_call", id: "vrc_1", call_id: "call_1", execution: "client", video_id: "clip" };
		const response = makeSseResponse([{ event: "response.completed", data: { type: "response.completed", response: { id: "resp_1", object: "response", status: "completed", output: [item] } } }, "[DONE]"]);
		const stream = resolveStreamForProtocol(response, baseArgs({ endpoint: "responses", protocol: "openai.responses", providerId: "openai" }), "responses");
		const { ir, rawResponse } = await consumeTextProtocolStreamToIR({ protocol: "openai.responses", stream, requestId: "req_1", model: "gpt-6.3-astra", provider: "openai" });
		expect(hasUsableIRChatResponse(ir)).toBe(true);
		expect(ir.choices[0].message.content).toContainEqual({ type: "responses_item", item });
		expect(rawResponse.output).toEqual([item]);
	});
	it("preserves native video read and persistent deadline items on Responses streams", async () => {
		const items = [{ type: "video_read_call", id: "vrc_1", call_id: "call_1", execution: "client", video_id: "clip", start_seconds: 1, end_seconds: 3 }, { type: "reasoning_deadline", id: "rd_1", deadline: "2026-12-12T00:00:00Z", reason: "activated" }];
		const frames = items.map((item, output_index) => ({ event: "response.output_item.done", data: { type: "response.output_item.done", output_index, item } }));
		frames.push({ event: "response.completed", data: { type: "response.completed", response: { id: "resp_1", object: "response", status: "completed", output: items } } } as any);
		const response = makeSseResponse([...frames, "[DONE]"]);
		const output = await readStreamText(resolveStreamForProtocol(response, baseArgs({ endpoint: "responses", protocol: "openai.responses", providerId: "openai" }), "responses"));
		const parsed = parseSseJsonFrames(output);
		expect(parsed.filter((frame) => frame.type === "response.output_item.done").map((frame) => frame.item)).toEqual(items);
		expect(parsed.find((frame) => frame.type === "response.completed")?.response.output).toEqual(items);
	});
	it.each([
		["chat", "openai.chat.completions"],
		["chat", "openai.responses"],
		["chat", "anthropic.messages"],
		["responses", "openai.chat.completions"],
		["responses", "openai.responses"],
		["responses", "anthropic.messages"],
	] as const)("streams %s upstream incrementally to %s", async (route, protocol) => {
		const upstream = deferredUpstream(route);
		const stream = resolveStreamForProtocol(
			upstream.response,
			baseArgs({ protocol, endpoint: protocol === "anthropic.messages" ? "messages" : route }),
			route,
		);
		await expectTextBeforeCompletion(stream, upstream.release, protocol);
	});

	it.each([
		"openai.chat.completions",
		"openai.responses",
		"anthropic.messages",
	] as const)("streams native Anthropic incrementally to %s", async (protocol) => {
		const upstream = deferredAnthropicUpstream();
		const responsesStream = upstream.stream.pipeThrough(
			createAnthropicToResponsesStreamTransformer("req_native_matrix", "test-model"),
		);
		const stream = resolveStreamForProtocol(
			new Response(responsesStream, { headers: { "Content-Type": "text/event-stream" } }),
			baseArgs({ providerId: "anthropic", protocol, endpoint: protocol === "anthropic.messages" ? "messages" : "responses" }),
			"responses",
		);
		await expectTextBeforeCompletion(stream, upstream.release, protocol);
	});

	it("converts chat stream to responses stream for /responses protocol", async () => {
		const upstream = makeSseResponse([
			{
				data: {
					id: "chatcmpl_1",
					object: "chat.completion.chunk",
					created: 1710000000,
					model: "test-model",
					choices: [{ index: 0, delta: { content: "Hello " } }],
				},
			},
			{
				data: {
					id: "chatcmpl_1",
					object: "chat.completion.chunk",
					created: 1710000000,
					model: "test-model",
					choices: [{ index: 0, delta: { content: "world" }, finish_reason: "stop" }],
					usage: { prompt_tokens: 3, completion_tokens: 2, total_tokens: 5 },
				},
			},
			"[DONE]",
		]);

		const stream = resolveStreamForProtocol(
			upstream,
			baseArgs({
				endpoint: "responses",
				protocol: "openai.responses",
			}),
			"chat",
		);

		const output = await readStreamText(stream);
		expect(output).toContain("event: response.created");
		expect(output).toContain("event: response.completed");
		expect(output).toContain("\"type\":\"message\"");
	});

	it("preserves Perplexity citations and search billing in the completed Responses event", async () => {
		const upstream = makeSseResponse([{
			data: {
				id: "pplx_stream_1",
				object: "chat.completion.chunk",
				created: 1710000000,
				model: "sonar-deep-research",
				choices: [{ index: 0, delta: { content: "Grounded" }, finish_reason: "stop" }],
				citations: ["https://example.com/source"],
				search_results: [{ title: "Source", url: "https://example.com/source", source: "web" }],
				usage: {
					prompt_tokens: 3,
					completion_tokens: 2,
					total_tokens: 5,
					citation_tokens: 7,
					num_search_queries: 2,
					search_context_size: "high",
					cost: { total_cost: 0.04 },
				},
			},
		}, "[DONE]"]);

		const stream = resolveStreamForProtocol(
			upstream,
			baseArgs({
				providerId: "perplexity",
				providerModelSlug: "sonar-deep-research",
				endpoint: "responses",
				protocol: "openai.responses",
			}),
			"chat",
		);

		const frames = parseSseJsonFrames(await readStreamText(stream));
		const completed = frames.find((frame) => frame?.response?.status === "completed")?.response;
		expect(completed.citations).toEqual(["https://example.com/source"]);
		expect(completed.search_results).toHaveLength(1);
		expect(completed.output[0].content[0].annotations[0]).toMatchObject({
			type: "url_citation",
			url: "https://example.com/source",
		});
		expect(completed.usage).toMatchObject({
			citation_tokens: 7,
			num_search_queries: 2,
			search_context_size: "high",
			cost: { total_cost: 0.04 },
		});
	});

	it("converts responses stream to anthropic messages stream for /messages protocol", async () => {
		const upstream = makeSseResponse([
			{
				event: "response.created",
				data: {
					response: {
						id: "resp_1",
						created_at: 1710000001,
						model: "test-model",
					},
				},
			},
			{
				event: "response.completed",
				data: {
					response: {
						id: "resp_1",
						object: "response",
						created_at: 1710000001,
						model: "test-model",
						status: "completed",
						output: [
							{
								type: "message",
								role: "assistant",
								content: [{ type: "output_text", text: "Hello world" }],
							},
							{
								type: "function_call",
								call_id: "call_1",
								name: "lookup",
								arguments: "{\"city\":\"SF\"}",
							},
						],
						usage: { input_tokens: 3, output_tokens: 2, total_tokens: 5 },
					},
				},
			},
			"[DONE]",
		]);

		const stream = resolveStreamForProtocol(
			upstream,
			baseArgs({
				endpoint: "messages",
				protocol: "anthropic.messages",
			}),
			"responses",
		);

		const output = await readStreamText(stream);
		expect(output).toContain("event: message_start");
		expect(output).toContain("event: content_block_start");
		expect(output).toContain("\"type\":\"tool_use\"");
		expect(output).toContain("\"stop_reason\":\"tool_use\"");
		expect(output).toContain("event: message_stop");
	});

	it("emits anthropic text deltas before the responses stream completes", async () => {
		const encoder = new TextEncoder();
		let releaseCompletion!: () => void;
		const completion = new Promise<void>((resolve) => {
			releaseCompletion = resolve;
		});
		const frame = (event: string, data: any) =>
			encoder.encode(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
		const upstream = new Response(new ReadableStream<Uint8Array>({
			start(controller) {
				controller.enqueue(frame("response.created", {
					response: { id: "resp_live", created_at: 1710000001, model: "test-model" },
				}));
				controller.enqueue(frame("response.output_text.delta", {
					delta: "Hello",
					output_index: 0,
					item_id: "msg_live",
				}));
				void completion.then(() => {
					controller.enqueue(frame("response.completed", {
						response: {
							id: "resp_live",
							object: "response",
							status: "completed",
							model: "test-model",
							output: [{
								id: "msg_live",
								type: "message",
								role: "assistant",
								content: [{ type: "output_text", text: "Hello" }],
							}],
							usage: { input_tokens: 1, output_tokens: 1 },
						},
					}));
					controller.close();
				});
			},
		}), { headers: { "Content-Type": "text/event-stream" } });

		const stream = resolveStreamForProtocol(
			upstream,
			baseArgs({ endpoint: "messages", protocol: "anthropic.messages" }),
			"responses",
		);
		const reader = stream.getReader();
		const decoder = new TextDecoder();
		let beforeCompletion = "";
		while (!beforeCompletion.includes('"text":"Hello"')) {
			const next = await readWithTimeout(reader, "timed out waiting for live delta");
			if (next.done) throw new Error("stream ended before live delta");
			beforeCompletion += decoder.decode(next.value, { stream: true });
		}

		expect(beforeCompletion).toContain("event: message_start");
		expect(beforeCompletion).toContain("event: content_block_delta");
		expect(beforeCompletion).not.toContain("event: message_stop");

		releaseCompletion();
		let afterCompletion = "";
		while (true) {
			const next = await reader.read();
			if (next.done) break;
			afterCompletion += decoder.decode(next.value, { stream: true });
		}
		expect(afterCompletion).toContain("event: message_stop");
	});

	it("keeps one ordered anthropic tool block across Responses item aliases", async () => {
		const upstream = makeSseResponse([
			{ event: "response.created", data: { response: { id: "resp_tool", model: "test-model" } } },
			{
				event: "response.reasoning_text.delta",
				data: { item_id: "reasoning_1", output_index: 0, delta: "Checking." },
			},
			{
				event: "response.output_item.added",
				data: {
					output_index: 1,
					item: { id: "item_1", call_id: "call_1", type: "function_call", name: "lookup" },
				},
			},
			{
				event: "response.function_call_arguments.delta",
				data: { item_id: "item_1", output_index: 1, delta: "{\"city\":\"SF\"}" },
			},
			{ event: "response.output_item.done", data: { output_index: 1, item: { id: "item_1", call_id: "call_1" } } },
			{
				event: "response.completed",
				data: { response: { id: "resp_tool", status: "completed", usage: { input_tokens: 2, output_tokens: 3 } } },
			},
		]);
		const stream = resolveStreamForProtocol(
			upstream,
			baseArgs({ endpoint: "messages", protocol: "anthropic.messages" }),
			"responses",
		);
		const frames = parseSseJsonFrames(await readStreamText(stream));
		const toolStarts = frames.filter((frame) => frame.type === "content_block_start" && frame.content_block?.type === "tool_use");
		expect(toolStarts).toHaveLength(1);
		expect(toolStarts[0].content_block).toMatchObject({ id: "call_1", name: "lookup" });
		expect(frames.filter((frame) => frame.delta?.type === "input_json_delta")).toHaveLength(1);
		const eventTypes = frames.map((frame) => frame.type);
		expect(eventTypes).toEqual([
			"message_start",
			"content_block_start",
			"content_block_delta",
			"content_block_stop",
			"content_block_start",
			"content_block_delta",
			"content_block_stop",
			"message_delta",
			"message_stop",
		]);
		expect(frames.find((frame) => frame.type === "message_delta")).toMatchObject({
			delta: { stop_reason: "tool_use" },
			usage: { input_tokens: 2, output_tokens: 3 },
		});
	});

	it("does not replay streamed text from the completed Responses output", async () => {
		const upstream = makeSseResponse([
			{ event: "response.created", data: { response: { id: "resp_text", model: "test-model" } } },
			{ event: "response.output_text.delta", data: { item_id: "message_1", output_index: 0, delta: "Hello" } },
			{ event: "response.output_text.done", data: { item_id: "message_1", output_index: 0 } },
			{
				event: "response.completed",
				data: {
					response: {
						id: "resp_text",
						status: "completed",
						output: [{ id: "message_1", type: "message", content: [{ type: "output_text", text: "Hello" }] }],
					},
				},
			},
		]);
		const frames = parseSseJsonFrames(await readStreamText(resolveStreamForProtocol(
			upstream,
			baseArgs({ endpoint: "messages", protocol: "anthropic.messages" }),
			"responses",
		)));
		expect(frames.filter((frame) => frame.delta?.type === "text_delta")).toHaveLength(1);
	});

	it("terminates anthropic messages when a Responses stream closes early", async () => {
		const upstream = makeSseResponse([
			{ event: "response.created", data: { response: { id: "resp_partial", model: "test-model" } } },
			{ event: "response.output_text.delta", data: { item_id: "message_1", output_index: 0, delta: "Partial" } },
		]);
		const frames = parseSseJsonFrames(await readStreamText(resolveStreamForProtocol(
			upstream,
			baseArgs({ endpoint: "messages", protocol: "anthropic.messages" }),
			"responses",
		)));
		expect(frames.slice(-3).map((frame) => frame.type)).toEqual([
			"content_block_stop",
			"message_delta",
			"message_stop",
		]);
	});

	it("converts chat-chunk stream to anthropic messages stream on responses route", async () => {
		const upstream = makeSseResponse([
			{
				data: {
					id: "chatcmpl_msg_1",
					object: "chat.completion.chunk",
					created: 1710000006,
					model: "test-model",
					choices: [{ index: 0, delta: { content: "Hello " } }],
				},
			},
			{
				data: {
					id: "chatcmpl_msg_1",
					object: "chat.completion.chunk",
					created: 1710000006,
					model: "test-model",
					choices: [{ index: 0, delta: { content: "there" }, finish_reason: "stop" }],
					usage: { prompt_tokens: 3, completion_tokens: 2, total_tokens: 5 },
				},
			},
			"[DONE]",
		]);

		const stream = resolveStreamForProtocol(
			upstream,
			baseArgs({
				endpoint: "messages",
				protocol: "anthropic.messages",
			}),
			"responses",
		);

		const output = await readStreamText(stream);
		expect(output).toContain("event: message_start");
		expect(output).toContain("event: content_block_delta");
		expect(output).toContain("\"text_delta\"");
		expect(output).toContain("event: message_stop");
	});

	it("converts responses function-call stream events to chat tool_call deltas", async () => {
		const upstream = makeSseResponse([
			{
				event: "response.created",
				data: {
					response: {
						id: "resp_fc_1",
						created_at: 1710000002,
						model: "test-model",
					},
				},
			},
			{
				event: "response.reasoning_text.delta",
				data: {
					item_id: "rs_fc_1",
					output_index: 0,
					delta: "Need a lookup.",
				},
			},
			{
				event: "response.output_item.added",
				data: {
					output_index: 1,
					item: {
						type: "function_call",
						id: "fc_item_1",
						call_id: "call_weather_1",
						name: "get_weather",
						arguments: "",
					},
				},
			},
			{
				event: "response.function_call_arguments.delta",
				data: {
					item_id: "fc_item_1",
					output_index: 1,
					delta: "{\"city\":\"SF\"}",
				},
			},
			{
				event: "response.function_call_arguments.done",
				data: {
					item_id: "fc_item_1",
					output_index: 1,
					name: "get_weather",
					arguments: "{\"city\":\"SF\"}",
				},
			},
			{
				event: "response.completed",
				data: {
					response: {
						id: "resp_fc_1",
						object: "response",
						created_at: 1710000002,
						model: "test-model",
						status: "completed",
						output: [
							{
								type: "function_call",
								call_id: "call_weather_1",
								name: "get_weather",
								arguments: "{\"city\":\"SF\"}",
							},
						],
						usage: { input_tokens: 2, output_tokens: 1, total_tokens: 3 },
					},
				},
			},
			"[DONE]",
		]);

		const stream = resolveStreamForProtocol(
			upstream,
			baseArgs({
				endpoint: "chat.completions",
				protocol: "openai.chat.completions",
			}),
			"responses",
		);

		const output = await readStreamText(stream);
		const chunks = parseSseJsonFrames(output).filter((payload) => payload?.object === "chat.completion.chunk");
		expect(accumulateChatToolCalls(chunks)).toEqual([
			{ index: 0, id: "call_weather_1", type: "function", name: "get_weather", arguments: "{\"city\":\"SF\"}" },
		]);
	});

	it("converts named responses tool_call stream events to chat tool_call deltas", async () => {
		const upstream = makeSseResponse([
			{
				event: "response.created",
				data: {
					response: {
						id: "resp_tc_1",
						created_at: 1710000002,
						model: "test-model",
					},
				},
			},
			{
				event: "response.output_item.added",
				data: {
					output_index: 0,
					item: {
						type: "tool_call",
						id: "tc_item_1",
						call_id: "call_weather_1",
						function: {
							name: "get_weather",
							arguments: "",
						},
					},
				},
			},
			{
				event: "response.function_call_arguments.delta",
				data: {
					item_id: "tc_item_1",
					output_index: 0,
					delta: "{\"city\":\"SF\"}",
				},
			},
			{
				event: "response.function_call_arguments.done",
				data: {
					item_id: "tc_item_1",
					output_index: 0,
					name: "get_weather",
					arguments: "{\"city\":\"SF\"}",
				},
			},
			"[DONE]",
		]);

		const stream = resolveStreamForProtocol(
			upstream,
			baseArgs({
				endpoint: "chat.completions",
				protocol: "openai.chat.completions",
				providerId: "poolside",
			}),
			"responses",
		);

		const output = await readStreamText(stream);
		const chunks = parseSseJsonFrames(output).filter((payload) => payload?.object === "chat.completion.chunk");
		for (const chunk of chunks) expect(chunk.choices?.[0]?.index).toBe(0);
		expect(accumulateChatToolCalls(chunks)).toEqual([
			{ index: 0, id: "call_weather_1", type: "function", name: "get_weather", arguments: "{\"city\":\"SF\"}" },
		]);
	});

	it.each(["{}", "{"])("keeps streamed indices when a snapshot inserts an earlier tool call (prefix %s)", async (prefix) => {
		const a = { type: "function_call", id: "fc_a", call_id: "call_a", name: "first", arguments: "{}" };
		const b = { type: "function_call", id: "fc_b", call_id: "call_b", name: "second", arguments: "{}" };
		const upstream = makeSseResponse([
			{ event: "response.output_item.added", data: { output_index: 1, item: { ...b, arguments: prefix } } },
			{ event: "response.completed", data: { response: { id: "resp_ab", status: "completed", output: [a, b] } } },
			"[DONE]",
		]);
		const stream = resolveStreamForProtocol(upstream, baseArgs(), "responses");
		const terminal = createChatStreamTerminal();
		const chunks = parseSseJsonFrames(await readStreamText(stream)).flatMap(frame => terminal.expand(frame));
		expect(accumulateChatToolCalls(chunks)).toEqual([
			{ index: 0, id: "call_b", type: "function", name: "second", arguments: "{}" },
			{ index: 1, id: "call_a", type: "function", name: "first", arguments: "{}" },
		]);
	});

	it("streams multi-delta tool arguments as fragments that concatenate to valid JSON", async () => {
		const upstream = makeSseResponse([
			{ event: "response.created", data: { response: { id: "resp_md", created_at: 1710000003, model: "test-model" } } },
			{
				event: "response.output_item.added",
				data: { output_index: 0, item: { type: "function_call", id: "fc_md", call_id: "call_md", name: "lookup", arguments: "" } },
			},
			{ event: "response.function_call_arguments.delta", data: { item_id: "fc_md", output_index: 0, delta: "{\"query\":" } },
			{ event: "response.function_call_arguments.delta", data: { item_id: "fc_md", output_index: 0, delta: "\"weather in " } },
			{ event: "response.function_call_arguments.delta", data: { item_id: "fc_md", output_index: 0, delta: "SF\"}" } },
			{ event: "response.function_call_arguments.done", data: { item_id: "fc_md", output_index: 0, name: "lookup", arguments: "{\"query\":\"weather in SF\"}" } },
			{
				event: "response.output_item.done",
				data: { output_index: 0, item: { type: "function_call", id: "fc_md", call_id: "call_md", name: "lookup", arguments: "{\"query\":\"weather in SF\"}" } },
			},
			"[DONE]",
		]);

		const stream = resolveStreamForProtocol(upstream, baseArgs(), "responses");
		const chunks = parseSseJsonFrames(await readStreamText(stream)).filter((payload) => payload?.object === "chat.completion.chunk");
		const toolDeltas = chunks.flatMap((chunk) => chunk.choices?.[0]?.delta?.tool_calls ?? []);

		expect(toolDeltas.filter((call: any) => call.id !== undefined)).toHaveLength(1);
		expect(toolDeltas.filter((call: any) => call.function?.name !== undefined)).toHaveLength(1);
		const [call] = accumulateChatToolCalls(chunks);
		expect(call).toEqual({ index: 0, id: "call_md", type: "function", name: "lookup", arguments: "{\"query\":\"weather in SF\"}" });
		expect(JSON.parse(call.arguments)).toEqual({ query: "weather in SF" });
	});

	it("emits full tool arguments once when only the done event carries them", async () => {
		const upstream = makeSseResponse([
			{ event: "response.created", data: { response: { id: "resp_done", created_at: 1710000004, model: "test-model" } } },
			{
				event: "response.output_item.added",
				data: { output_index: 0, item: { type: "function_call", id: "fc_done", call_id: "call_done", name: "lookup", arguments: "" } },
			},
			{ event: "response.function_call_arguments.done", data: { item_id: "fc_done", output_index: 0, name: "lookup", arguments: "{\"a\":1}" } },
			"[DONE]",
		]);

		const stream = resolveStreamForProtocol(upstream, baseArgs(), "responses");
		const chunks = parseSseJsonFrames(await readStreamText(stream)).filter((payload) => payload?.object === "chat.completion.chunk");
		expect(accumulateChatToolCalls(chunks)).toEqual([
			{ index: 0, id: "call_done", type: "function", name: "lookup", arguments: "{\"a\":1}" },
		]);
	});

	it("keeps interleaved parallel tool calls separate", async () => {
		const upstream = makeSseResponse([
			{ event: "response.created", data: { response: { id: "resp_par", created_at: 1710000005, model: "test-model" } } },
			{ event: "response.output_item.added", data: { output_index: 0, item: { type: "function_call", id: "fc_a", call_id: "call_a", name: "first", arguments: "" } } },
			{ event: "response.output_item.added", data: { output_index: 1, item: { type: "function_call", id: "fc_b", call_id: "call_b", name: "second", arguments: "" } } },
			{ event: "response.function_call_arguments.delta", data: { item_id: "fc_a", output_index: 0, delta: "{\"x\":" } },
			{ event: "response.function_call_arguments.delta", data: { item_id: "fc_b", output_index: 1, delta: "{\"y\":" } },
			{ event: "response.function_call_arguments.delta", data: { item_id: "fc_a", output_index: 0, delta: "1}" } },
			{ event: "response.function_call_arguments.delta", data: { item_id: "fc_b", output_index: 1, delta: "2}" } },
			"[DONE]",
		]);

		const stream = resolveStreamForProtocol(upstream, baseArgs(), "responses");
		const chunks = parseSseJsonFrames(await readStreamText(stream)).filter((payload) => payload?.object === "chat.completion.chunk");
		expect(accumulateChatToolCalls(chunks)).toEqual([
			{ index: 0, id: "call_a", type: "function", name: "first", arguments: "{\"x\":1}" },
			{ index: 1, id: "call_b", type: "function", name: "second", arguments: "{\"y\":2}" },
		]);
	});

	it("assembles tool arguments split across fragmented SSE network chunks", async () => {
		const body = [
			`event: response.output_item.added\ndata: ${JSON.stringify({ output_index: 0, item: { type: "function_call", id: "fc_frag", call_id: "call_frag", name: "lookup", arguments: "" } })}\n\n`,
			`event: response.function_call_arguments.delta\ndata: ${JSON.stringify({ item_id: "fc_frag", output_index: 0, delta: "{\"k\":" })}\n\n`,
			`event: response.function_call_arguments.delta\ndata: ${JSON.stringify({ item_id: "fc_frag", output_index: 0, delta: "\"v\"}" })}\n\n`,
			"data: [DONE]\n\n",
		].join("");
		const encoder = new TextEncoder();
		const upstream = new Response(new ReadableStream<Uint8Array>({
			start(controller) {
				for (let offset = 0; offset < body.length; offset += 7) {
					controller.enqueue(encoder.encode(body.slice(offset, offset + 7)));
				}
				controller.close();
			},
		}), { headers: { "Content-Type": "text/event-stream" } });

		const stream = resolveStreamForProtocol(upstream, baseArgs(), "responses");
		const chunks = parseSseJsonFrames(await readStreamText(stream)).filter((payload) => payload?.object === "chat.completion.chunk");
		expect(accumulateChatToolCalls(chunks)).toEqual([
			{ index: 0, id: "call_frag", type: "function", name: "lookup", arguments: "{\"k\":\"v\"}" },
		]);
	});

	it("does not convert generic responses tool_call completions to chat tool_call deltas", async () => {
		const upstream = makeSseResponse([
			{
				event: "response.created",
				data: {
					response: {
						id: "resp_fc_shadow",
						created_at: 1710000002,
						model: "test-model",
					},
				},
			},
			{
				event: "response.function_call_arguments.done",
				data: {
					item_id: "fc_shadow",
					output_index: 0,
					name: "tool_call",
					arguments: "{\"timezones\":[\"UTC\"]}",
				},
			},
			{
				event: "response.completed",
				data: {
					response: {
						id: "resp_fc_shadow",
						object: "response",
						created_at: 1710000002,
						model: "test-model",
						status: "completed",
						output: [],
						usage: { input_tokens: 2, output_tokens: 1, total_tokens: 3 },
					},
				},
			},
			"[DONE]",
		]);

		const stream = resolveStreamForProtocol(
			upstream,
			baseArgs({
				endpoint: "chat.completions",
				protocol: "openai.chat.completions",
			}),
			"responses",
		);

		const output = await readStreamText(stream);
		const chunks = parseSseJsonFrames(output).filter((payload) => payload?.object === "chat.completion.chunk");
		expect(chunks.some((payload) => Array.isArray(payload?.choices?.[0]?.delta?.tool_calls))).toBe(false);
	});

	it("emits output_item function-call events when transforming chat stream to responses", async () => {
		const upstream = makeSseResponse([
			{
				data: {
					id: "chatcmpl_fc_1",
					object: "chat.completion.chunk",
					created: 1710000003,
					model: "test-model",
					choices: [{
						index: 0,
						delta: {
							tool_calls: [{
								index: 0,
								id: "call_weather_2",
								type: "function",
								function: {
									name: "get_weather",
									arguments: "{\"city\":\"",
								},
							}],
						},
					}],
				},
			},
			{
				data: {
					id: "chatcmpl_fc_1",
					object: "chat.completion.chunk",
					created: 1710000003,
					model: "test-model",
					choices: [{
						index: 0,
						delta: {
							tool_calls: [{
								index: 0,
								type: "function",
								function: {
									arguments: "SF\"}",
								},
							}],
						},
						finish_reason: "tool_calls",
					}],
					usage: { prompt_tokens: 2, completion_tokens: 2, total_tokens: 4 },
				},
			},
			"[DONE]",
		]);

		const stream = resolveStreamForProtocol(
			upstream,
			baseArgs({
				endpoint: "responses",
				protocol: "openai.responses",
			}),
			"chat",
		);

		const output = await readStreamText(stream);
		expect(output).toContain("event: response.output_item.added");
		expect(output).toContain("event: response.function_call_arguments.delta");
		expect(output).toContain("event: response.function_call_arguments.done");
		expect(output).toContain("event: response.output_item.done");
	});

	it("normalizes MiniMax XML interleaving into reasoning + function_call events", async () => {
		const upstream = makeSseResponse([
			{
				data: {
					id: "chatcmpl_mm_1",
					object: "chat.completion.chunk",
					created: 1710000004,
					model: "minimax-m2",
					choices: [{
						index: 0,
						delta: {
							content: "<think>plan the tool call</think>",
						},
					}],
				},
			},
			{
				data: {
					id: "chatcmpl_mm_1",
					object: "chat.completion.chunk",
					created: 1710000004,
					model: "minimax-m2",
					choices: [{
						index: 0,
						delta: {
							content: "<invoke name=\"get_weather\"><parameter name=\"city\">London</parameter></invoke>",
						},
						finish_reason: "stop",
					}],
					usage: { prompt_tokens: 4, completion_tokens: 3, total_tokens: 7 },
				},
			},
			"[DONE]",
		]);

		const stream = resolveStreamForProtocol(
			upstream,
			baseArgs({
				providerId: "minimax",
				endpoint: "responses",
				protocol: "openai.responses",
				ir: {
					messages: [{ role: "user", content: [{ type: "text", text: "hello" }] }],
					model: "minimax/minimax-m2",
					stream: true,
					tools: [{ name: "get_weather", description: "Get weather", parameters: { type: "object" } }],
					toolChoice: { name: "get_weather" },
				},
			}),
			"chat",
		);

		const output = await readStreamText(stream);
		expect(output).toContain("event: response.reasoning_text.delta");
		expect(output).toContain("event: response.output_item.added");
		expect(output).toContain("event: response.function_call_arguments.done");
		expect(output).toContain("\"name\":\"get_weather\"");
		expect(output).not.toContain("<invoke");
	});

	it("preserves image output when converting chat stream to responses stream", async () => {
		const upstream = makeSseResponse([
			{
				data: {
					id: "chatcmpl_img_1",
					object: "chat.completion.chunk",
					created: 1710000005,
					model: "gemini-2.5-flash-image",
					choices: [{ index: 0, delta: { content: "Done." } }],
				},
			},
			{
				data: {
					id: "chatcmpl_img_1",
					object: "chat.completion",
					created: 1710000005,
					model: "gemini-2.5-flash-image",
					choices: [{
						index: 0,
						message: {
							role: "assistant",
							content: "Done.",
							images: [{
								type: "image_url",
								image_url: { url: "data:image/png;base64,ZmFrZS1pbWFnZQ==" },
							}],
						},
						finish_reason: "stop",
					}],
					usage: { prompt_tokens: 2, completion_tokens: 3, total_tokens: 5 },
				},
			},
			"[DONE]",
		]);

		const stream = resolveStreamForProtocol(
			upstream,
			baseArgs({
				providerId: "google-ai-studio",
				endpoint: "responses",
				protocol: "openai.responses",
			}),
			"chat",
		);

		const output = await readStreamText(stream);
		const frames = parseSseJsonFrames(output);
		const completed = frames.find((payload) => payload?.response?.object === "response" && payload.response.status !== "in_progress");
		const outputItems = completed?.response?.output ?? [];
		const messageItem = outputItems.find((item: any) => item?.type === "message");
		const imageBlock = Array.isArray(messageItem?.content)
			? messageItem.content.find((part: any) => part?.type === "output_image")
			: null;

		expect(imageBlock).toBeDefined();
		expect(typeof imageBlock?.image_url?.url === "string" || typeof imageBlock?.b64_json === "string").toBe(true);
	});

	it("preserves delta-only image output when chat stream never emits a final snapshot", async () => {
		const upstream = makeSseResponse([
			{
				data: {
					id: "chatcmpl_img_delta_1",
					object: "chat.completion.chunk",
					created: 1710000008,
					model: "gemini-2.5-flash-image",
					choices: [{
						index: 0,
						delta: {
							content: "Done.",
							images: [{
								type: "image_url",
								image_url: { url: "data:image/png;base64,ZmFrZS1pbWFnZQ==" },
							}],
						},
						finish_reason: "stop",
					}],
					usage: { prompt_tokens: 2, completion_tokens: 3, total_tokens: 5 },
				},
			},
			"[DONE]",
		]);

		const stream = resolveStreamForProtocol(
			upstream,
			baseArgs({
				providerId: "google-ai-studio",
				endpoint: "responses",
				protocol: "openai.responses",
			}),
			"chat",
		);

		const output = await readStreamText(stream);
		const frames = parseSseJsonFrames(output);
		const completed = frames.find((payload) => payload?.response?.object === "response" && payload.response.status !== "in_progress");
		const outputItems = completed?.response?.output ?? [];
		const messageItem = outputItems.find((item: any) => item?.type === "message");
		const imageBlock = Array.isArray(messageItem?.content)
			? messageItem.content.find((part: any) => part?.type === "output_image")
			: null;

		expect(imageBlock).toBeDefined();
		expect(typeof imageBlock?.image_url?.url === "string" || typeof imageBlock?.b64_json === "string").toBe(true);
	});

	it("preserves audio output when converting chat stream to responses stream", async () => {
		const upstream = makeSseResponse([
			{
				data: {
					id: "chatcmpl_audio_1",
					object: "chat.completion.chunk",
					created: 1710000007,
					model: "lyria-3-pro",
					choices: [{ index: 0, delta: { content: "Done." } }],
				},
			},
			{
				data: {
					id: "chatcmpl_audio_1",
					object: "chat.completion",
					created: 1710000007,
					model: "lyria-3-pro",
					choices: [{
						index: 0,
						message: {
							role: "assistant",
							content: "Done.",
							audios: [{
								type: "audio_url",
								audio_url: { url: "data:audio/wav;base64,UklGRlIAAABXQVZFZm10" },
								format: "wav",
							}],
						},
						finish_reason: "stop",
					}],
					usage: { prompt_tokens: 2, completion_tokens: 3, total_tokens: 5 },
				},
			},
			"[DONE]",
		]);

		const stream = resolveStreamForProtocol(
			upstream,
			baseArgs({
				providerId: "google-ai-studio",
				endpoint: "responses",
				protocol: "openai.responses",
			}),
			"chat",
		);

		const output = await readStreamText(stream);
		const frames = parseSseJsonFrames(output);
		const completed = frames.find((payload) => payload?.response?.object === "response" && payload.response.status !== "in_progress");
		const outputItems = completed?.response?.output ?? [];
		const messageItem = outputItems.find((item: any) => item?.type === "message");
		const audioBlock = Array.isArray(messageItem?.content)
			? messageItem.content.find((part: any) => part?.type === "output_audio")
			: null;

		expect(audioBlock).toBeDefined();
		expect(typeof audioBlock?.audio_url?.url === "string" || typeof audioBlock?.b64_json === "string").toBe(true);
	});
});

// https://docs.mistral.ai/capabilities/reasoning: delta.content is a list holding a
// ThinkChunk while the model thinks, a list holding the closing ThinkChunk and the
// first TextChunk at the transition, then a plain string.
function mistralReasoningUpstream(): Response {
	const chunk = (content: unknown, extra: Record<string, unknown> = {}) => ({
		data: {
			id: "mistral_stream_1",
			object: "chat.completion.chunk",
			created: 1710000000,
			model: "zai-glm-5-3",
			choices: [{ index: 0, delta: { content }, finish_reason: null, ...extra }],
		},
	});
	return makeSseResponse([
		chunk([{ type: "thinking", thinking: [{ type: "text", text: "Add 5 and 3." }] }]),
		chunk([
			{ type: "thinking", thinking: [{ type: "text", text: " It is 8." }], signature: "sig-abc" },
			{ type: "text", text: "The answer " },
		]),
		chunk("is 8.", { finish_reason: "stop" }),
		{
			data: {
				id: "mistral_stream_1",
				object: "chat.completion.chunk",
				created: 1710000000,
				model: "zai-glm-5-3",
				choices: [],
				usage: { prompt_tokens: 3, completion_tokens: 9, total_tokens: 12 },
			},
		},
		"[DONE]",
	]);
}

describe("Mistral reasoning chunk-list streams", () => {
	it("rewrites chunk-list deltas to string content and reasoning_content for Chat clients", async () => {
		const stream = resolveStreamForProtocol(
			mistralReasoningUpstream(),
			baseArgs({ providerId: "mistral", providerModelSlug: "zai-glm-5-3" }),
			"chat",
		);
		const chunks = parseSseJsonFrames(await readStreamText(stream));
		const deltas = chunks.map((chunk) => chunk.choices?.[0]?.delta).filter(Boolean);

		expect(deltas.every((delta) => delta.content === undefined || typeof delta.content === "string")).toBe(true);
		expect(deltas.map((delta) => delta.reasoning_content ?? "").join("")).toBe("Add 5 and 3. It is 8.");
		expect(deltas.map((delta) => delta.content ?? "").join("")).toBe("The answer is 8.");

		// The ThinkChunk signature reaches the client sealed, with the reasoning it signs.
		const detail = deltas.flatMap((delta) => delta.reasoning_details ?? [])[0];
		expect(detail).toMatchObject({ type: "reasoning.text", text: "Add 5 and 3. It is 8.", format: "mistral-v1" });
		expect(openReasoningState(detail.signature)).toMatchObject({
			format: "mistral-v1", kind: "signature", value: "sig-abc", provider: "mistral", model: "test-model",
		});
	});

	it.each(["mistral", "mistral-eu"])("streams the reasoning and the whole answer to Responses clients (%s)", async (providerId) => {
		const stream = resolveStreamForProtocol(
			mistralReasoningUpstream(),
			baseArgs({ providerId, providerModelSlug: "zai-glm-5-3", endpoint: "responses", protocol: "openai.responses" }),
			"chat",
		);
		const output = await readStreamText(stream);
		const deltasOf = (eventName: string) => output.split("\n\n")
			.filter((frame) => frame.startsWith(`event: ${eventName}\n`))
			.map((frame) => JSON.parse(frame.slice(frame.indexOf("data: ") + 6)).delta)
			.join("");
		const reasoning = deltasOf("response.reasoning_text.delta");
		const text = deltasOf("response.output_text.delta");
		const completed = parseSseJsonFrames(output).find((frame) => frame?.response?.status === "completed")?.response;

		expect(reasoning).toBe("Add 5 and 3. It is 8.");
		expect(text).toBe("The answer is 8.");
		expect(JSON.stringify(completed)).not.toContain("[object Object]");
		expect(completed.output.find((item: any) => item.type === "message").content[0].text).toBe("The answer is 8.");
		const reasoningItem = completed.output.find((item: any) => item.type === "reasoning");
		expect(openReasoningState(reasoningItem.encrypted_content)).toMatchObject({ format: "mistral-v1", value: "sig-abc", provider: providerId });
	});
});

// https://docs.tokenfactory.nebius.com/api-reference/inference/create-a-response:
// Nebius Responses streams are data-only frames with no `event:` line.
function nebiusEventlessResponsesUpstream(): Response {
	const response = {
		id: "resp_nebius_1",
		object: "response",
		created_at: 1710000001,
		model: "Qwen/Qwen3-235B-A22B-Instruct-2507",
	};
	return makeSseResponse([
		{ data: { type: "response.created", response: { ...response, status: "in_progress", output: [] } } },
		{ data: { type: "response.output_text.delta", item_id: "msg_1", output_index: 0, content_index: 0, delta: "Hello " } },
		{ data: { type: "response.output_text.delta", item_id: "msg_1", output_index: 0, content_index: 0, delta: "world" } },
		{
			data: {
				type: "response.completed",
				response: {
					...response,
					status: "completed",
					output: [{ type: "message", id: "msg_1", role: "assistant", content: [{ type: "output_text", text: "Hello world" }] }],
					usage: { input_tokens: 3, output_tokens: 2, total_tokens: 5 },
				},
			},
		},
		"[DONE]",
	]);
}

describe("Responses streams without event lines", () => {
	it("streams text and the final usage chunk to Chat clients", async () => {
		const stream = resolveStreamForProtocol(
			nebiusEventlessResponsesUpstream(),
			baseArgs({ providerId: "nebius-token-factory", providerModelSlug: "Qwen/Qwen3-235B-A22B-Instruct-2507" }),
			"responses",
		);
		const chunks = parseSseJsonFrames(await readStreamText(stream));
		const text = chunks.map((chunk) => chunk.choices?.[0]?.delta?.content ?? "").join("");

		expect(text).toBe("Hello world");
		expect(chunks.some((chunk) => chunk.choices?.[0]?.finish_reason === "stop")).toBe(true);
		expect(chunks.find((chunk) => chunk.usage)?.usage).toMatchObject({ prompt_tokens: 3, completion_tokens: 2 });
	});

	it("names each event for Responses clients", async () => {
		const stream = resolveStreamForProtocol(
			nebiusEventlessResponsesUpstream(),
			baseArgs({ providerId: "nebius-token-factory", endpoint: "responses", protocol: "openai.responses" }),
			"responses",
		);
		const output = await readStreamText(stream);

		expect(output).toContain("event: response.output_text.delta\n");
		expect(output).toContain("event: response.completed\n");
		expect(output).not.toContain("event: response.event\n");
	});

	it("surfaces a data-only error frame to Chat clients", async () => {
		const stream = resolveStreamForProtocol(
			makeSseResponse([
				{ data: { type: "response.created", response: { id: "resp_nebius_2", status: "in_progress", output: [] } } },
				{ data: { type: "error", message: "Unable to process request. Repeat the request later.", code: "server_error" } },
				"[DONE]",
			]),
			baseArgs({ providerId: "nebius-token-factory" }),
			"responses",
		);
		const chunks = parseSseJsonFrames(await readStreamText(stream));

		expect(chunks.some((chunk) => chunk.error)).toBe(true);
	});
});
