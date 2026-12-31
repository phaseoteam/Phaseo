import { describe, expect, it } from "vitest";
import {
	normalizeImageConfig,
	normalizeModalities,
	normalizeOpenAIToolChoice,
	normalizeProviderGeoPreferences,
	normalizeThinkingConfig,
	normalizeResponseFormat,
	resolveAllowedTools,
	resolveTextServiceTier,
} from "./text-normalizers";

describe("normalizeResponseFormat", () => {
	it("maps string json_object", () => {
		expect(normalizeResponseFormat("json_object")).toEqual({
			type: "json_object",
		});
	});

	it("maps json_schema and preserves strict=false", () => {
		expect(
			normalizeResponseFormat({
				type: "json_schema",
				json_schema: {
					name: "schema_name",
					strict: false,
					schema: { type: "object" },
				},
			}),
		).toEqual({
			type: "json_schema",
			name: "schema_name",
			strict: false,
			schema: { type: "object" },
		});
	});

	it("falls back to text for unsupported object types", () => {
		expect(normalizeResponseFormat({ type: "unsupported" })).toEqual({
			type: "text",
		});
	});
});

describe("normalizeImageConfig", () => {
	it("maps image_config fields to IR shape", () => {
		expect(
			normalizeImageConfig({
				aspect_ratio: "1:1",
				image_size: "2K",
				font_inputs: [{ font_url: "https://cdn/fonts/test.ttf", text: "hello" }],
				super_resolution_references: ["https://example.com/ref.png"],
			}),
		).toEqual({
			aspectRatio: "1:1",
			imageSize: "2K",
			fontInputs: [{ fontUrl: "https://cdn/fonts/test.ttf", text: "hello" }],
			superResolutionReferences: ["https://example.com/ref.png"],
		});
	});

	it("accepts camelCase aliases and reference image passthrough fields", () => {
		expect(
			normalizeImageConfig({
				aspectRatio: "9:16",
				imageSize: "0.5K",
				includeRaiReason: true,
				referenceImages: [{ referenceType: "REFERENCE_TYPE_RAW" }],
			}),
		).toEqual({
			aspectRatio: "9:16",
			imageSize: "0.5K",
			includeRaiReason: true,
			referenceImages: [{ referenceType: "REFERENCE_TYPE_RAW" }],
			fontInputs: undefined,
			superResolutionReferences: undefined,
		});
	});

	it("returns undefined for non-object values", () => {
		expect(normalizeImageConfig(null)).toBeUndefined();
		expect(normalizeImageConfig(undefined)).toBeUndefined();
		expect(normalizeImageConfig("foo")).toBeUndefined();
	});
});

describe("normalizeModalities", () => {
	it("normalizes casing and response modality aliases", () => {
		expect(normalizeModalities(["IMAGE", "text", "images", "Audio", "audios"])).toEqual([
			"image",
			"text",
			"audio",
		]);
	});
});

describe("normalizeThinkingConfig", () => {
	it("maps generic thinking controls to IR reasoning", () => {
		expect(
			normalizeThinkingConfig({
				enabled: true,
				effort: "high",
				max_tokens: 1200,
				include_thoughts: false,
			}),
		).toEqual({
			enabled: true,
			effort: "high",
			maxTokens: 1200,
			includeThoughts: false,
		});
	});
});

describe("resolveTextServiceTier", () => {
	it("normalizes supported service tiers", () => {
		expect(resolveTextServiceTier({ service_tier: "standard" })).toBe("standard");
		expect(resolveTextServiceTier({ service_tier: "batch" })).toBe("batch");
	});

	it("keeps explicit priority and flex tiers", () => {
		expect(
			resolveTextServiceTier({
				service_tier: "flex",
			}),
		).toBe("flex");
		expect(resolveTextServiceTier({ service_tier: "priority" })).toBe("priority");
	});

	it("returns undefined when neither value is usable", () => {
		expect(resolveTextServiceTier({})).toBeUndefined();
		expect(resolveTextServiceTier({ service_tier: "auto" })).toBeUndefined();
	});

	it("normalizes an explicit default tier to standard", () => {
		expect(resolveTextServiceTier({ service_tier: "default" })).toBe("standard");
	});
});

describe("normalizeOpenAIToolChoice", () => {
	it("maps string values", () => {
		expect(normalizeOpenAIToolChoice("auto")).toBe("auto");
		expect(normalizeOpenAIToolChoice("none")).toBe("none");
		expect(normalizeOpenAIToolChoice("required")).toBe("required");
		expect(normalizeOpenAIToolChoice("any")).toBe("required");
	});

	it("maps function object values", () => {
		expect(
			normalizeOpenAIToolChoice({
				type: "function",
				function: { name: "get_weather" },
			}),
		).toEqual({ name: "get_weather" });
	});

	it("maps native tool object values", () => {
		expect(
			normalizeOpenAIToolChoice({
				type: "web_search_preview",
			}),
		).toEqual({ name: "web_search_preview" });
	});

	it("maps allowed_tools to its mode instead of a tool named allowed_tools", () => {
		// Responses keeps the fields flat.
		expect(normalizeOpenAIToolChoice({
			type: "allowed_tools",
			mode: "auto",
			tools: [{ type: "function", name: "get_weather" }, { type: "function", name: "search" }],
		})).toBe("auto");
		expect(normalizeOpenAIToolChoice({
			type: "allowed_tools",
			mode: "required",
			tools: [{ type: "function", name: "get_weather" }, { type: "function", name: "search" }],
		})).toBe("required");
		// Chat nests them under allowed_tools; required with one tool forces that tool.
		expect(normalizeOpenAIToolChoice({
			type: "allowed_tools",
			allowed_tools: { mode: "required", tools: [{ type: "function", function: { name: "get_weather" } }] },
		})).toEqual({ name: "get_weather" });
		expect(normalizeOpenAIToolChoice({ type: "allowed_tools" })).toBe("auto");
	});

	it("maps a custom tool choice to the named tool", () => {
		// Responses form.
		expect(normalizeOpenAIToolChoice({ type: "custom", name: "grammar" })).toEqual({ name: "grammar" });
		// Chat form, with the name nested under `custom`.
		expect(normalizeOpenAIToolChoice({ type: "custom", custom: { name: "grammar" } })).toEqual({ name: "grammar" });
	});

	it("applies unknown string fallback when configured", () => {
		expect(
			normalizeOpenAIToolChoice("something-else", {
				unknownStringFallback: "auto",
			}),
		).toBe("auto");
	});

	it("preserves unknown string values as named tool choices by default", () => {
		expect(normalizeOpenAIToolChoice("web_search_preview")).toEqual({
			name: "web_search_preview",
		});
	});
});

describe("normalizeProviderGeoPreferences", () => {
	it("maps provider routing geo controls into IR geo preferences", () => {
		expect(
			normalizeProviderGeoPreferences({
				provider: {
					required_execution_region: "eu",
					requiredDataRegion: "de",
					require_zero_data_retention: true,
					inferenceGeo: "us",
				},
			}),
		).toEqual({
			requiredExecutionRegion: "eu",
			requiredDataRegion: "de",
			requireZeroDataRetention: true,
			inferenceGeo: "us",
		});
	});

	it("returns undefined when no geo controls are present", () => {
		expect(normalizeProviderGeoPreferences({ provider: {} })).toBeUndefined();
	});
});

describe("resolveAllowedTools", () => {
	const tools: any[] = [
		{ name: "get_weather", parameters: {} },
		{ name: "grammar", type: "custom", parameters: {} },
		{ name: "web_search_preview", type: "web_search_preview", parameters: {} },
		{ name: "mcp", type: "mcp", parameters: {}, raw: { type: "mcp", server_label: "docs" } },
		{ name: "mcp", type: "mcp", parameters: {}, raw: { type: "mcp", server_label: "billing" } },
	];

	it("names the defined tools each Chat or Responses entry allows", () => {
		expect(resolveAllowedTools({
			type: "allowed_tools",
			allowed_tools: { mode: "auto", tools: [
				{ type: "function", function: { name: "get_weather" } },
				{ type: "custom", custom: { name: "grammar" } },
			] },
		}, tools)).toEqual({ names: ["get_weather", "grammar"], unmatched: [] });
		expect(resolveAllowedTools({
			type: "allowed_tools",
			mode: "required",
			tools: [{ type: "function", name: "get_weather" }, { type: "web_search_preview" }, { type: "mcp", server_label: "docs" }],
		}, tools)).toEqual({ names: ["get_weather", "web_search_preview", "mcp"], unmatched: [] });
	});

	it("keeps first-match order and repeated misses across named and hosted entries", () => {
		const choice = { type: "allowed_tools", tools: [
			{ custom: { name: "grammar" } },
			{ name: "missing", type: "mcp" },
			{ type: "mcp", server_label: "docs" },
			{ function: { name: "get_weather" } },
			{ name: "grammar" },
			{ name: "missing" },
			{ type: "mcp", server_label: "unknown" },
		] };
		expect(resolveAllowedTools(choice, tools)).toEqual({
			names: ["grammar", "mcp", "get_weather"],
			unmatched: ["missing", "missing", "mcp"],
		});
		expect(resolveAllowedTools(choice, undefined)).toEqual({
			names: [],
			unmatched: ["grammar", "missing", "mcp", "get_weather", "grammar", "missing", "mcp"],
		});
	});

	it("reports entries that name no defined tool", () => {
		expect(resolveAllowedTools({
			type: "allowed_tools",
			mode: "auto",
			tools: [{ type: "function", name: "get_weather" }, { type: "function", name: "missing" }, { type: "file_search" }],
		}, tools)).toEqual({ names: ["get_weather"], unmatched: ["missing", "file_search"] });
	});

	it("restricts nothing for other choices or an empty list", () => {
		expect(resolveAllowedTools("auto", tools)).toBeUndefined();
		expect(resolveAllowedTools({ type: "function", name: "get_weather" }, tools)).toBeUndefined();
		expect(resolveAllowedTools({ type: "allowed_tools", mode: "auto", tools: [] }, tools)).toBeUndefined();
	});
});
