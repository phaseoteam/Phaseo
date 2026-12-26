import { describe, expect, it } from "vitest";
import {
	adaptRequestFromUpstreamError,
	shouldFallbackToChatFromError,
} from "../retry-policy";

describe("adaptRequestFromUpstreamError", () => {

	it.each([
		"tools", "tools[0].type", "tools[0].function", "tools[0].function.strict",
		"tools[0].function.parameters.required", "tools[0].parameters.properties.city",
		"tool_choice", "tool_choice.type", "tool_choice.function", "parallel_tool_calls",
		"functions", "functions[0].parameters", "function_call",
	])("preserves the tool contract when the provider rejects %s", (param) => {
		const parameters = { properties: { city: { type: "string" } }, required: ["city"] };
		const fn = { name: "weather", parameters, strict: true };
		const request = {
			tools: [{ type: "function", function: fn, parameters }],
			tool_choice: { type: "function", function: { name: "weather" } },
			parallel_tool_calls: false, functions: [fn], function_call: "none",
		};
		expect(adaptRequestFromUpstreamError({
			providerId: "example", route: "chat", request,
			errorText: "Unsupported parameter", errorPayload: { error: { param } },
		})).toEqual({ request, changed: false, dropped: [] });
	});

	it("still removes an optional tool description without changing its schema", () => {
		const fn = { name: "weather", parameters: { type: "object" } };
		const result = adaptRequestFromUpstreamError({
			providerId: "example", route: "chat",
			request: { tools: [{ type: "function", function: { ...fn, description: "weather" } }] },
			errorText: "Unsupported parameter tools[0].function.description", errorPayload: null,
		});
		expect(result.request.tools).toEqual([{ type: "function", function: fn }]);
	});

	it.each(["input", "input_items"])("keeps required call names under %s", (root) => {
		for (const type of ["function_call", "custom_tool_call"]) {
			const request = { [root]: [{ type, name: "lookup", call_id: "a", arguments: "{}" }] };
			expect(adaptRequestFromUpstreamError({
				providerId: "example", route: "responses", request,
				errorText: "Unsupported parameter " + root + "[0].name", errorPayload: null,
			})).toEqual({ request, changed: false, dropped: [] });
		}
	});

	it.each(["tools[0].name", "tools[0].function.name", "tool_choice.function.name", "tool_choice.name"])(
		"keeps tool identity at %s", (param) => {
			const tool = { type: "function", name: "lookup", function: { name: "lookup" } };
			const request = { tools: [tool], tool_choice: tool };
			expect(adaptRequestFromUpstreamError({
				providerId: "example", route: "chat", request,
				errorText: "Unsupported parameter " + param, errorPayload: null,
			})).toEqual({ request, changed: false, dropped: [] });
		},
	);

	it.each(["max_tokens", "max_completion_tokens"])("declines conflicting limits for %s", (param) => {
		const request = { max_tokens: 32, max_completion_tokens: 512 };
		expect(adaptRequestFromUpstreamError({
			providerId: "example", route: "chat", request,
			errorText: "Unsupported parameter " + param, errorPayload: null,
		})).toEqual({ request, changed: false, dropped: [] });
	});
	it.each([
		["max_tokens is unsupported", "max_tokens", "max_completion_tokens", 512],
		["Unsupported input_items", "input_items", "input", "hello"],
		["input is not supported", "input", "input_items", "hello"],
		["Unsupported max_completion_tokens", "max_completion_tokens", "max_tokens", 512],
	] as const)("handles message-only rejection: %s", (errorText, key, alias, value) => {
		expect(adaptRequestFromUpstreamError({
			providerId: "example", route: "responses", request: { [key]: value }, errorText, errorPayload: null,
		}).request).toEqual({ [alias]: value });
	});

	it.each([
		{ error: { param: "body.max_tokens" } },
		{ details: [{ loc: ["body", "max_tokens"], msg: "unsupported" }] },
		{ details: [{ path: ["request", "max_tokens"], message: "unsupported" }] },
	])("normalizes structured request prefixes", (errorPayload) => {
		expect(adaptRequestFromUpstreamError({
			providerId: "example", route: "chat", request: { max_tokens: 512 },
			errorText: "Unsupported parameter", errorPayload,
		}).request).toEqual({ max_completion_tokens: 512 });
	});

	it.each(["input", "input_items"])("protects %s except optional names", (root) => {
		const item = { role: "user", content: "hi" };
		const request = { [root]: [{ ...item, name: "alice" }] };
		const adapt = (field: string) => adaptRequestFromUpstreamError({
			providerId: "example", route: "responses", request,
			errorText: "Unsupported parameter " + root + "[0]." + field, errorPayload: null,
		});
		expect(adapt("name").request).toEqual({ [root]: [item] });
		expect(adapt("content").changed).toBe(false);
		expect(adapt("role").changed).toBe(false);
	});

	it("declines array deletion and unrelated nested alias rewrites", () => {
		const request = { tools: [{ type: "function" }], max_tokens: 512 };
		const result = adaptRequestFromUpstreamError({
			providerId: "example", route: "chat", request, errorText: "options.max_tokens is unsupported",
			errorPayload: { details: [{ path: ["tools", 0], message: "unsupported" }] },
		});
		expect(result).toEqual({ request, changed: false, dropped: [] });
	});

	it("drops unsupported top-level parameters reported by provider", () => {
		const baseRequest = {
			model: "provider/model",
			input: "hello",
			service_tier: "default",
			stream_options: { include_usage: true },
		};

		const adapted = adaptRequestFromUpstreamError({
			providerId: "example",
			route: "chat",
			request: baseRequest,
			errorText: "Unsupported parameter: service_tier. Unknown parameter stream_options",
			errorPayload: null,
		});

		expect(adapted.changed).toBe(true);
		expect(adapted.request.service_tier).toBeUndefined();
		expect(adapted.request.stream_options).toBeUndefined();
		expect(adapted.dropped).toEqual(expect.arrayContaining(["service_tier", "stream_options"]));
	});

	it("drops nested paths from validation error details", () => {
		const baseRequest = {
			model: "provider/model",
			messages: [
				{ role: "user", name: "alice", content: "hello" },
				{ role: "assistant", name: "bob", content: "hi" },
			],
		};

		const adapted = adaptRequestFromUpstreamError({
			providerId: "example",
			route: "chat",
			request: baseRequest,
			errorText: "",
			errorPayload: {
				details: [
					{
						path: ["messages", 0, "name"],
						message: "additional property not allowed",
					},
				],
			},
		});

		expect(adapted.changed).toBe(true);
		expect(adapted.request.messages).toEqual([
			{ role: "user", content: "hello" },
			{ role: "assistant", name: "bob", content: "hi" },
		]);
		expect(adapted.dropped).toEqual(["messages.0.name"]);
		expect(baseRequest.messages[0]?.name).toBe("alice");
	});

	it.each(["messages", "messages[0]", "messages[0].role", "/messages/0/content", "messages.0.content.0.text"])(
		"declines unsafe removal of %s", (param) => {
			const request = { messages: [{ role: "user", content: [{ type: "text", text: "hello" }] }] };
			expect(adaptRequestFromUpstreamError({
				providerId: "example", route: "chat", request,
				errorText: "Unsupported parameter", errorPayload: { error: { param } },
			})).toEqual({ request, changed: false, dropped: [] });
		},
	);

	it.each([
		["max_tokens", "max_completion_tokens", 512],
		["max_completion_tokens", "max_tokens", 512],
		["input", "input_items", [{ role: "user", content: "hello" }]],
		["input_items", "input", [{ role: "user", content: "hello" }]],
	] as const)("preserves %s when the provider recommends %s", (param, replacement, value) => {
		const errorPayload = { error: {
			param, message: `Unsupported parameter: '${param}'. Use '${replacement}' instead.`,
		} };
		expect(adaptRequestFromUpstreamError({
			providerId: "example", route: param.startsWith("input") ? "responses" : "chat",
			request: { [param]: value }, errorText: JSON.stringify(errorPayload), errorPayload,
		})).toEqual({ request: { [replacement]: value }, changed: true, dropped: [param] });
	});

	it("keeps sibling options and Responses input when rejecting a nested option", () => {
		const adapted = adaptRequestFromUpstreamError({
			providerId: "example",
			route: "responses",
			request: { input: "hello", options: { keep: true, extra: false } },
			errorText: "Unsupported parameter: options.extra. Extra input not permitted",
			errorPayload: null,
		});
		expect(adapted.request).toEqual({ input: "hello", options: { keep: true } });
		expect(adapted.dropped).toEqual(["options.extra"]);
	});

	it("maps max_completion_tokens -> max_tokens when unsupported", () => {
		const adapted = adaptRequestFromUpstreamError({
			providerId: "example",
			route: "chat",
			request: {
				model: "provider/model",
				max_completion_tokens: 512,
			},
			errorText: "unknown parameter max_completion_tokens",
			errorPayload: null,
		});

		expect(adapted.changed).toBe(true);
		expect(adapted.request.max_completion_tokens).toBeUndefined();
		expect(adapted.request.max_tokens).toBe(512);
	});

	it("maps input_items -> input when unsupported", () => {
		const adapted = adaptRequestFromUpstreamError({
			providerId: "example",
			route: "responses",
			request: {
				model: "provider/model",
				input_items: [{ type: "message", role: "user", content: "hi" }],
			},
			errorText: "unsupported parameter input_items",
			errorPayload: null,
		});

		expect(adapted.changed).toBe(true);
		expect(adapted.request.input_items).toBeUndefined();
		expect(adapted.request.input).toBeDefined();
	});
});

describe("shouldFallbackToChatFromError", () => {
	it("falls back for responses 404-style errors", () => {
		expect(shouldFallbackToChatFromError({
			route: "responses",
			status: 404,
			errorText: "Not found",
		})).toBe(true);
	});

	it("does not fallback for non-responses routes", () => {
		expect(shouldFallbackToChatFromError({
			route: "chat",
			status: 404,
			errorText: "Not found",
		})).toBe(false);
	});
});

