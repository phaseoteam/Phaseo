import { describe, test, expect } from "vitest";
import { resolveGatewayPath } from "./endpoint-paths";
import { buildEndpointRoutes, ENDPOINT_OPTIONS } from "./endpointRoutes";
import { buildExamplePayload, jsonToPythonLiteral } from "./quickstartPayloads";
import { PHASEO_METHODS, OPENAI_METHODS } from "./quickstartSdkConfig";

describe("Extraction quickstart", () => {
	test("uses the dedicated route, typed invoice fields and native SDK resources", () => {
		expect(resolveGatewayPath("extraction.extract")).toBe("/extractions");
		expect(buildExamplePayload("extractions", "cloudflare/clairic")).toEqual({
			model: "cloudflare/clairic",
			input: "Invoice INV-2291. Total due: USD 1080. No purchase order is listed.",
			fields: { invoice_number: { type: "text" }, total: { type: "number" }, purchase_order: { type: "text" } },
		});
		expect(PHASEO_METHODS.extractions).toEqual({ ts: "extractions.create", py: "extractions.create" });
		expect(OPENAI_METHODS.extractions).toBeUndefined();
		expect(buildEndpointRoutes([{ value: "extractions", label: "Extractions" }])[0].path).toBe("/v1/extractions");
	});
});

describe("Parse quickstart", () => {
	test("uses the dedicated Parse route", () => {
		expect(resolveGatewayPath("parse")).toBe("/parse");
		expect(ENDPOINT_OPTIONS).toContainEqual({
			value: "parse",
			label: "Document Parse",
		});
		expect(
			buildEndpointRoutes([{ value: "parse", label: "Document Parse" }]),
		).toEqual([
			expect.objectContaining({
				value: "parse",
				method: "POST",
				path: "/v1/parse",
			}),
		]);
	});

	test("builds a valid document-image request", () => {
		expect(buildExamplePayload("parse", "cohere/parse-v5.0")).toEqual({
			model: "cohere/parse-v5.0",
			document: {
				type: "image_url",
				image_url: "https://cohere.com/favicon-32x32.png",
			},
			output_format: "markdown",
		});
	});
});

describe("Decisions quickstart", () => {
	test("uses the public Decisions route and typed question payload", () => {
		expect(resolveGatewayPath("decisions.make")).toBe("/decisions");
		expect(ENDPOINT_OPTIONS).toContainEqual({
			value: "decisions",
			label: "Decisions",
		});
		expect(
			buildEndpointRoutes([{ value: "decisions", label: "Decisions" }]),
		).toEqual([
			expect.objectContaining({
				value: "decisions",
				method: "POST",
				path: "/v1/decisions",
			}),
		]);

		expect(buildExamplePayload("decisions", "typesafe/jev-1.13.0")).toMatchObject({
			model: "typesafe/jev-1.13.0",
			state: expect.objectContaining({ account_tier: "pro" }),
			questions: expect.objectContaining({
				department: expect.objectContaining({ type: "choice" }),
				is_urgent: expect.objectContaining({
					type: "noul",
					criteria: expect.objectContaining({
						true: expect.any(String),
						false: expect.any(String),
					}),
				}),
				customer_impact: expect.objectContaining({ type: "score" }),
			}),
		});
	});

	test("preserves string criteria keys in Python examples", () => {
		const payload = buildExamplePayload("decisions", "typesafe/jev-1.13.0");
		const python = jsonToPythonLiteral(JSON.stringify(payload, null, 2));

		expect(python).toContain('"true": "The customer is blocked');
		expect(python).toContain('"false": "The request can follow');
	});
});

describe("Video quickstart", () => {
	test.each([
		// No stored options here: the generic default, which Omni accepts as 720p 16:9.
		["google/gemini-omni-flash", 5, "1280x720"],
		["google/veo-3.1", 4, "720p"],
		["openai/sora-2", 4, "720x1280"],
		["minimax/hailuo-2.3", 6, "768P"],
	])("sends %s a duration and size it accepts, never duration_seconds", (model, duration, size) => {
		const payload = buildExamplePayload("video.generation", model);
		expect(payload).toMatchObject({ model, duration, size });
		expect(payload).not.toHaveProperty("duration_seconds");
	});
});

describe("ScaleDown task model quickstarts", () => {
	test("Toolcall examples carry tools in each text protocol's shape", () => {
		const chat = buildExamplePayload("chat.completions", "scaledown/toolcall") as any;
		expect(chat.tools[0]).toEqual(expect.objectContaining({ type: "function", function: expect.objectContaining({ name: "get_weather" }) }));
		expect(chat.tool_choice).toBe("auto");
		const responses = buildExamplePayload("responses", "scaledown/toolcall-1") as any;
		expect(responses.tools[0]).toEqual(expect.objectContaining({ type: "function", name: "get_weather" }));
		const messages = buildExamplePayload("messages", "scaledown/toolcall") as any;
		expect(messages.tools[0]).toEqual(expect.objectContaining({ name: "get_weather", input_schema: expect.any(Object) }));
		expect(messages.max_tokens).toBeGreaterThan(0);
	});

	test("Extract examples send a JSON schema", () => {
		expect((buildExamplePayload("chat.completions", "scaledown/extract") as any).response_format.type).toBe("json_schema");
		expect((buildExamplePayload("responses", "scaledown/extract-1") as any).text.format.type).toBe("json_schema");
		expect((buildExamplePayload("messages", "scaledown/extract") as any).output_config.format.type).toBe("json_schema");
	});

	test("Summarize sends the text to summarize, and other endpoints and models are unchanged", () => {
		const chat = buildExamplePayload("chat.completions", "scaledown/summarize") as any;
		expect(chat.messages.at(-1).content).toContain("Phaseo routes each request");
		expect(buildExamplePayload("decisions", "scaledown/classify-1")).toHaveProperty("questions");
		expect(buildExamplePayload("chat.completions", "openai/gpt-6.1-terra")).toHaveProperty("messages.1.content", "Give me one fun fact about cURL.");
	});

	test("Compress sends context to shorten before the question, with a rate", () => {
		const chat = buildExamplePayload("chat.completions", "scaledown/compress") as any;
		expect(chat.messages[0]).toEqual(expect.objectContaining({ role: "system", content: expect.stringContaining("Phaseo routes each request") }));
		expect(chat.messages.at(-1).role).toBe("user");
		expect(chat.provider_options).toEqual({ scaledown: { rate: "auto" } });
		expect((buildExamplePayload("responses", "scaledown/compress") as any).instructions).toContain("Phaseo routes each request");
		const messages = buildExamplePayload("messages", "scaledown/compress") as any;
		expect(messages.system).toContain("Phaseo routes each request");
		expect(messages.max_tokens).toBeGreaterThan(0);
	});
});
