import { describe, expect, it } from "vitest";
import { createChatStreamTerminal } from "./chat-stream-terminal";

const snapshot = (extra: Record<string, unknown> = {}) => ({
	id: "req_1",
	object: "chat.completion",
	created: 1,
	model: "m",
	nativeResponseId: "resp_up",
	choices: [{ index: 0, message: { role: "assistant", content: "Hello" }, finish_reason: "length" }],
	usage: { prompt_tokens: 3, completion_tokens: 2, total_tokens: 5 },
	...extra,
});

describe("createChatStreamTerminal", () => {
	it("replaces the snapshot with a finish chunk and a usage chunk after streamed deltas", () => {
		const terminal = createChatStreamTerminal();
		const delta = { id: "req_1", object: "chat.completion.chunk", choices: [{ index: 0, delta: { content: "Hello" }, finish_reason: null }] };
		expect(terminal.expand(delta)).toEqual([delta]);
		const out = terminal.expand(snapshot());
		expect(out).toEqual([
			{ object: "chat.completion.chunk", id: "req_1", created: 1, model: "m", nativeResponseId: "resp_up", choices: [{ index: 0, delta: {}, finish_reason: "length" }] },
			{ object: "chat.completion.chunk", id: "req_1", created: 1, model: "m", nativeResponseId: "resp_up", choices: [], usage: { prompt_tokens: 3, completion_tokens: 2, total_tokens: 5 } },
		]);
	});

	it("streams the snapshot content when no delta carried it", () => {
		const out = createChatStreamTerminal().expand(snapshot({
			choices: [{
				index: 0,
				message: { role: "assistant", content: "", tool_calls: [{ id: "call_1", type: "function", function: { name: "f", arguments: "{}" } }] },
				finish_reason: "tool_calls",
			}],
		}));
		expect(out.map((chunk) => chunk.object)).toEqual(["chat.completion.chunk", "chat.completion.chunk", "chat.completion.chunk"]);
		expect(out[0].choices[0].delta).toEqual({
			role: "assistant",
			tool_calls: [{ index: 0, id: "call_1", type: "function", function: { name: "f", arguments: "{}" } }],
		});
		expect(out[1].choices[0].finish_reason).toBe("tool_calls");
	});

	it("does not repeat a finish_reason or usage the stream already sent, and keeps gateway fields", () => {
		const terminal = createChatStreamTerminal();
		terminal.expand({ object: "chat.completion.chunk", choices: [{ index: 0, delta: { content: "Hello" }, finish_reason: "stop" }] });
		terminal.expand({ object: "chat.completion.chunk", choices: [], usage: { prompt_tokens: 3 } });
		const out = terminal.expand(snapshot({ meta: { routing: {} } }));
		expect(out).toEqual([
			{ object: "chat.completion.chunk", id: "req_1", created: 1, model: "m", nativeResponseId: "resp_up", choices: [], meta: { routing: {} } },
		]);
		expect(createChatStreamTerminal().expand(snapshot()).flatMap((chunk) => chunk.choices.map((choice: any) => choice.finish_reason)).filter(Boolean)).toEqual(["length"]);
	});

	it("sends reasoning text as both reasoning_content and reasoning", () => {
		const terminal = createChatStreamTerminal();
		const [chunk] = terminal.expand({ object: "chat.completion.chunk", choices: [{ index: 0, delta: { reasoning_content: "think" }, finish_reason: null }] });
		expect(chunk.choices[0].delta).toEqual({ reasoning_content: "think", reasoning: "think" });
		const [alias] = terminal.expand({ object: "chat.completion.chunk", choices: [{ index: 0, delta: { reasoning: "more" }, finish_reason: null }] });
		expect(alias.choices[0].delta).toEqual({ reasoning: "more", reasoning_content: "more" });
		const fromSnapshot = createChatStreamTerminal().expand(snapshot({
			choices: [{ index: 0, message: { role: "assistant", content: "Hi", reasoning_content: "why" }, finish_reason: "stop" }],
		}));
		expect(fromSnapshot[0].choices[0].delta).toMatchObject({ content: "Hi", reasoning_content: "why", reasoning: "why" });
	});

	it("fills an empty reasoning alias from the other name", () => {
		const terminal = createChatStreamTerminal();
		const [chunk] = terminal.expand({ object: "chat.completion.chunk", choices: [{ index: 0, delta: { reasoning_content: "think", reasoning: "" }, finish_reason: null }] });
		expect(chunk.choices[0].delta).toEqual({ reasoning_content: "think", reasoning: "think" });
		const [reverse] = terminal.expand({ object: "chat.completion.chunk", choices: [{ index: 0, delta: { reasoning_content: "", reasoning: "more" }, finish_reason: null }] });
		expect(reverse.choices[0].delta).toEqual({ reasoning_content: "more", reasoning: "more" });
	});
});

it("recovers missing fields and only the unstreamed text suffix per choice", () => {
	const terminal = createChatStreamTerminal();
	const chunk = { object: "chat.completion.chunk", choices: [
		{ index: 0, delta: { reasoning: "think" } },
		{ index: 1, delta: { content: "Hi" } },
	] };
	terminal.expand(chunk);
	terminal.expand({ ...chunk, choices: [{ index: 1, delta: { content: " th" } }] });
	const images = [{ image_url: { url: "https://example.org/image" } }];
	const final = snapshot({ choices: [
		{ index: 0, message: { reasoning_content: "think", content: "Hi there", images, tool_calls: [{ id: "a" }] } },
		{ index: 1, message: { content: "Hi there" } },
	] });
	const out = terminal.expand(final);
	expect(out[0].choices[0].delta).toEqual({
		role: "assistant", content: "Hi there", images, tool_calls: [{ index: 0, id: "a" }],
	});
	expect(out[1].choices[0].delta).toEqual({ role: "assistant", content: "ere" });
	expect(terminal.expand(final)).toEqual([]);
});

it("recovers only missing arguments and unseen calls by choice and call index", () => {
	const terminal = createChatStreamTerminal();
	const call = (args: string) => ({ function: { arguments: args } });
	terminal.expand({ object: "chat.completion.chunk", choices: [
		{ index: 2, delta: { tool_calls: [call('{"key":'), { index: 5, ...call("{}") }] } },
		{ index: 0, delta: { tool_calls: [{ index: 0, id: "b" }] } },
	] });
	terminal.expand({ object: "chat.completion.chunk", choices: [
		{ index: 2, delta: { tool_calls: [{ index: 0, ...call("1") }] } },
	] });
	const second = { id: "new", type: "function", function: { name: "g", arguments: "{}" } };
	const final = snapshot({ choices: [
		{ index: 0, message: { tool_calls: [{ id: "b", ...call("{}") }] } },
		{ index: 2, message: { tool_calls: [
			{ id: "a", ...call('{"key":123}') }, second, { index: 5, ...call("{}") },
		] } },
	] });
	const out = terminal.expand(final);
	expect(out.slice(0, 2).map(chunk => chunk.choices[0])).toEqual([
		{ index: 0, delta: { role: "assistant", tool_calls: [{ index: 0, ...call("{}") }] }, finish_reason: null },
		{ index: 2, delta: { role: "assistant", tool_calls: [
			{ index: 0, ...call("23}") }, { index: 1, ...second },
		] }, finish_reason: null },
	]);
	expect(terminal.expand(final)).toEqual([]);
});

it("skips divergent and oversized argument prefixes without suppressing unrelated calls", () => {
	const terminal = createChatStreamTerminal();
	const large = "x".repeat(65537);
	const call = (index: number, args: string) => ({ index, function: { arguments: args } });
	terminal.expand({ object: "chat.completion.chunk", choices: [
		{ index: 0, delta: { tool_calls: [call(3, large), call(1, "ab")] } },
	] });
	const final = snapshot({ choices: [{ index: 0, message: {
		tool_calls: [call(1, "ac"), call(3, large + "!"), call(7, "{}")],
	} }] });
	expect(terminal.expand(final)[0].choices[0].delta.tool_calls).toEqual([call(7, "{}")]);
	expect(terminal.expand(final)).toEqual([]);
});

it("does not replay untracked calls when a choice exceeds the tracking limit", () => {
	const terminal = createChatStreamTerminal();
	const calls = Array.from({ length: 1025 }, (_, index) => ({ index, function: { arguments: "{}" } }));
	terminal.expand({ object: "chat.completion.chunk", choices: [{ index: 0, delta: { tool_calls: calls } }] });
	const final = snapshot({ choices: [{ index: 0, message: { tool_calls: calls } }] });
	expect(terminal.expand(final)[0].choices[0].delta).toEqual({});
	expect(terminal.expand(final)).toEqual([]);
});

it("recovers only unseen annotations per choice across repeated and divergent snapshots", () => {
	const { expand } = createChatStreamTerminal();
	const a = { type: "url_citation", url_citation: { url: "https://a", start_index: 0 } };
	const b = { type: "url_citation", url_citation: { url: "https://a", start_index: 4 } };
	const c = { type: "url_citation", url_citation: { url: "https://c" } };
	expand({ object: "chat.completion.chunk", choices: [{ index: 0, delta: { annotations: [a] } }] });
	const recover = (annotations: unknown[], index = 0) =>
		expand({ object: "chat.completion", choices: [{ index, message: { annotations } }] })
			.flatMap((frame) => frame.choices[0].delta.annotations ?? []);
	expect(recover([b, a, b])).toEqual([b]);
	expect(recover([a, b])).toEqual([]);
	expect(recover([c])).toEqual([c]);
	expect(recover([a], 1)).toEqual([a]);
});
