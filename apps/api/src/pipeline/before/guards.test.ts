import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { guardJson, makeMeta, parseW3cTraceContext } from "./guards";
import { clearRuntime, configureRuntime } from "@/runtime/env";

describe("parseW3cTraceContext", () => {
	it("accepts version 00 and preserves valid tracestate", () => {
		expect(parseW3cTraceContext(
			`00-${"1".repeat(32)}-${"2".repeat(16)}-03`,
			"vendor=value,other=opaque",
		)).toEqual({
			traceId: "1".repeat(32),
			parentSpanId: "2".repeat(16),
			traceFlags: 1,
			traceState: "vendor=value,other=opaque",
		});
	});

	it("accepts additive future versions and rejects invalid identifiers", () => {
		expect(parseW3cTraceContext(
			`01-${"1".repeat(32)}-${"2".repeat(16)}-01-extra`,
		)).toMatchObject({ traceFlags: 1 });
		expect(parseW3cTraceContext(`00-${"0".repeat(32)}-${"2".repeat(16)}-01`)).toBeNull();
		expect(parseW3cTraceContext(`ff-${"1".repeat(32)}-${"2".repeat(16)}-01`)).toBeNull();
	});
});

describe("guardJson", () => {
	it("allows larger embedded decision media while bounding the decisions endpoint", async () => {
		const request = (bytes: number) => new Request("https://gateway.local/v1/decisions", {
			method: "POST", headers: { "content-type": "application/json", "content-length": String(bytes) },
			body: "{}",
		});
		expect((await guardJson(request(24 * 1024 * 1024), "team_test", "req_test", { endpoint: "decisions" })).ok).toBe(true);
		expect((await guardJson(request(24 * 1024 * 1024), "team_test", "req_test", { endpoint: "chat.completions" })).ok).toBe(false);
		const result = await guardJson(request(37 * 1024 * 1024 + 1), "team_test", "req_test", { endpoint: "decisions" });
		expect(result.ok).toBe(false);
		if (!result.ok) expect(result.response.status).toBe(413);
	});
	it.each([
		["repeated fields", (form: FormData) => { form.append("models", "a/one"); form.append("models", "b/two"); }],
		["bracket fields", (form: FormData) => { form.append("models[]", "a/one"); form.append("models[]", "b/two"); }],
		["a JSON array", (form: FormData) => { form.append("models", JSON.stringify(["a/one", "b/two"])); }],
	])("parses multipart models fallbacks sent as %s", async (_label, appendModels) => {
		const form = new FormData();
		form.set("model", "openai/gpt-4o-transcribe");
		appendModels(form);
		const result = await guardJson(new Request("https://gateway.local/v1/audio/transcriptions", {
			method: "POST",
			body: form,
		}), "team_test", "req_test");

		expect(result.ok && result.value.models).toEqual(["a/one", "b/two"]);
	});

	it("parses a single multipart models field as a one-entry list", async () => {
		const form = new FormData();
		form.set("model", "openai/gpt-4o-transcribe");
		form.set("models", "a/one");
		const result = await guardJson(new Request("https://gateway.local/v1/audio/transcriptions", {
			method: "POST",
			body: form,
		}), "team_test", "req_test");

		expect(result.ok && result.value.models).toEqual(["a/one"]);
	});

	it("parses multipart form-data bodies including files and array fields", async () => {
		const form = new FormData();
		form.set("model", "openai/gpt-4o-transcribe");
		form.append("file", new File([new Uint8Array([1, 2, 3])], "sample.wav", { type: "audio/wav" }));
		form.append("include[]", "logprobs");
		form.append("include", "timestamps");
		form.append("timestamp_granularities[]", "word");
		form.append("languages[]", "en");
		form.append("languages", "fr");
		form.append("keywords[]", "Phaseo");
		form.append("known_speaker_names[]", "Alice");
		form.append("known_speaker_references[]", "data:audio/wav;base64,UklGRg==");
		form.append("chunking_strategy", JSON.stringify({ type: "server_vad", silence_duration_ms: 500 }));
		form.append("provider", JSON.stringify({ order: ["openai"] }));

		const req = new Request("https://gateway.local/v1/audio/transcriptions", {
			method: "POST",
			body: form,
		});

		const result = await guardJson(req, "team_test", "req_test");
		expect(result.ok).toBe(true);
		if (!result.ok) return;

		expect(result.value.model).toBe("openai/gpt-4o-transcribe");
		expect(Array.isArray(result.value.include)).toBe(true);
		expect(result.value.include).toEqual(["logprobs", "timestamps"]);
		expect(result.value.timestamp_granularities).toEqual(["word"]);
		expect(result.value.languages).toEqual(["en", "fr"]);
		expect(result.value.keywords).toEqual(["Phaseo"]);
		expect(result.value.known_speaker_names).toEqual(["Alice"]);
		expect(result.value.known_speaker_references).toEqual(["data:audio/wav;base64,UklGRg=="]);
		expect(result.value.chunking_strategy).toEqual({ type: "server_vad", silence_duration_ms: 500 });
		expect(result.value.provider).toEqual({ order: ["openai"] });
		expect(typeof File !== "undefined" && result.value.file instanceof File).toBe(true);
	});

	it("parses multipart routing, beta and boolean audio fields", async () => {
		const form = new FormData();
		form.set("model", "openai/gpt-4o-transcribe");
		form.append("file", new File([new Uint8Array([1, 2, 3])], "sample.wav", { type: "audio/wav" }));
		form.append("routing", JSON.stringify({ only: ["openai"] }));
		form.append("beta", JSON.stringify({ something: true }));
		form.append("echo_upstream_request", "false");
		const result = await guardJson(new Request("https://gateway.local/v1/audio/transcriptions", {
			method: "POST",
			body: form,
		}), "team_test", "req_test");
		expect(result.ok).toBe(true);
		if (!result.ok) return;
		expect(result.value.routing).toEqual({ only: ["openai"] });
		expect(result.value.beta).toEqual({ something: true });
		expect(result.value.echo_upstream_request).toBe(false);

		const trueForm = new FormData();
		trueForm.set("model", "openai/gpt-4o-transcribe");
		trueForm.append("file", new File([new Uint8Array([1, 2, 3])], "sample.wav", { type: "audio/wav" }));
		trueForm.append("echo_upstream_request", "true");
		const trueResult = await guardJson(new Request("https://gateway.local/v1/audio/transcriptions", {
			method: "POST",
			body: trueForm,
		}), "team_test", "req_test");
		expect(trueResult.ok && trueResult.value.echo_upstream_request).toBe(true);
	});

	it("parses a multipart config field sent as JSON into an object", async () => {
		const form = new FormData();
		form.set("model", "eleven-labs/scribe-v3");
		form.append("file", new File([new Uint8Array([1, 2, 3])], "sample.mp3", { type: "audio/mpeg" }));
		form.append("config", JSON.stringify({ elevenlabs: { numbers_format: "digits", secondary_language_codes: ["es", "fr"] } }));
		const result = await guardJson(new Request("https://gateway.local/v1/audio/transcriptions", {
			method: "POST",
			body: form,
		}), "team_test", "req_test");

		expect(result.ok && result.value.config).toEqual({ elevenlabs: { numbers_format: "digits", secondary_language_codes: ["es", "fr"] } });
	});

	it("returns invalid_json for malformed JSON requests", async () => {
		const req = new Request("https://gateway.local/v1/chat/completions", {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: "{not-json",
		});
		const result = await guardJson(req, "team_test", "req_test");
		expect(result.ok).toBe(false);
		if (result.ok) return;
		expect(result.response.status).toBe(400);
	});

	it("rejects a declared request body that exceeds the configured limit", async () => {
		const req = new Request("https://gateway.local/v1/chat/completions", {
			method: "POST",
			headers: {
				"content-type": "application/json",
				"content-length": "128",
			},
			body: JSON.stringify({ model: "test" }),
		});
		const result = await guardJson(req, "team_test", "req_test", { maxBytes: 64 });
		expect(result.ok).toBe(false);
		if (result.ok) return;
		expect(result.response.status).toBe(413);
	});

	it("stops reading a streamed request body once it crosses the limit", async () => {
		const req = new Request("https://gateway.local/v1/chat/completions", {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: new ReadableStream({
				start(controller) {
					controller.enqueue(new TextEncoder().encode('{"value":"'));
					controller.enqueue(new TextEncoder().encode("x".repeat(80)));
					controller.enqueue(new TextEncoder().encode('"}'));
					controller.close();
				},
			}),
			duplex: "half",
		} as RequestInit & { duplex: "half" });
		const result = await guardJson(req, "team_test", "req_test", { maxBytes: 64 });
		expect(result.ok).toBe(false);
		if (result.ok) return;
		expect(result.response.status).toBe(413);
	});
});

describe("makeMeta session_id handling", () => {
	beforeEach(() => {
		configureRuntime({
			SUPABASE_URL: "https://example.supabase.co",
			SUPABASE_SERVICE_ROLE_KEY: "service-role-key",
			GATEWAY_CACHE: {} as KVNamespace,
			NODE_ENV: "test",
		} as any);
	});

	afterEach(() => {
		clearRuntime();
	});

	it("uses body session_id for text endpoints and ignores session headers", () => {
		const req = new Request("https://gateway.local/v1/chat/completions", {
			method: "POST",
			headers: {
				"x-session-id": "header-session",
			},
		});

		const meta = makeMeta({
			endpoint: "chat.completions",
			apiKeyId: "key_123",
			apiKeyRef: "kid_123",
			apiKeyKid: "kid_123",
			requestId: "req_123",
			stream: false,
			req,
			rawBody: {
				session_id: "body-session",
			},
		});

		expect(meta.sessionId).toBe("body-session");
	});

	it("does not read session headers for text endpoints when body session_id is absent", () => {
		const req = new Request("https://gateway.local/v1/responses", {
			method: "POST",
			headers: {
				"x-session-id": "header-session",
			},
		});

		const meta = makeMeta({
			endpoint: "responses",
			apiKeyId: "key_123",
			apiKeyRef: "kid_123",
			apiKeyKid: "kid_123",
			requestId: "req_123",
			stream: false,
			req,
			rawBody: {},
		});

		expect(meta.sessionId).toBeNull();
	});

	it("continues to allow session headers for non-text endpoints", () => {
		const req = new Request("https://gateway.local/v1/images/generations", {
			method: "POST",
			headers: {
				"x-session-id": "header-session",
			},
		});

		const meta = makeMeta({
			endpoint: "images.generations",
			apiKeyId: "key_123",
			apiKeyRef: "kid_123",
			apiKeyKid: "kid_123",
			requestId: "req_123",
			stream: false,
			req,
			rawBody: {},
		});

		expect(meta.sessionId).toBe("header-session");
	});

	it("preserves the request-entry timestamp supplied by the pipeline timer", () => {
		const req = new Request("https://gateway.local/v1/chat/completions", {
			method: "POST",
		});
		const startedAtMs = 1_784_738_000_123;

		const meta = makeMeta({
			endpoint: "chat.completions",
			apiKeyId: "key_123",
			apiKeyRef: "kid_123",
			apiKeyKid: "kid_123",
			requestId: "req_123",
			stream: true,
			req,
			startedAtMs,
		});

		expect(meta.startedAtMs).toBe(startedAtMs);
	});

	it("keeps validated request labels on the pipeline metadata", () => {
		const req = new Request("https://gateway.local/v1/responses", { method: "POST" });
		const meta = makeMeta({
			endpoint: "responses",
			apiKeyId: "key_123",
			apiKeyRef: "kid_123",
			apiKeyKid: "kid_123",
			requestId: "req_123",
			stream: false,
			req,
			labels: [{ key: "team", value: "support" }],
		});

		expect(meta.labels).toEqual([{ key: "team", value: "support" }]);
	});

	it("reads body metadata and uses its trace_id only without a traceparent header", () => {
		const base = {
			endpoint: "chat.completions" as const,
			apiKeyId: "key_123",
			apiKeyRef: "kid_123",
			apiKeyKid: "kid_123",
			requestId: "req_123",
			stream: false,
			rawBody: { metadata: { trace_id: "4bf92f35-77b3-4da6-a3ce-929d0e0e4736", trace_name: "checkout" } },
		};
		const fromMetadata = makeMeta({ ...base, req: new Request("https://gateway.local/v1/chat/completions", { method: "POST" }) });
		expect(fromMetadata.requestMetadata).toEqual({ trace_id: "4bf92f35-77b3-4da6-a3ce-929d0e0e4736", trace_name: "checkout" });
		expect(fromMetadata.otelTraceContext?.traceId).toBe("4bf92f3577b34da6a3ce929d0e0e4736");

		const fromHeader = makeMeta({
			...base,
			req: new Request("https://gateway.local/v1/chat/completions", {
				method: "POST",
				headers: { traceparent: `00-${"1".repeat(32)}-${"2".repeat(16)}-01` },
			}),
		});
		expect(fromHeader.otelTraceContext?.traceId).toBe("1".repeat(32));
	});
});
