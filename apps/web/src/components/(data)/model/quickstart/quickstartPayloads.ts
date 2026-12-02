import { getDefaultVideoRoomParams } from "@/lib/chat/roomModelSettings";
import type { QuickstartRequestContext } from "./requestContext";

type RoutingMode = "price" | "latency" | "throughput";

type QuickstartRoutingPreference = {
	routingMode: RoutingMode | null;
};

const SORT_TO_ROUTING_MODE: Record<string, RoutingMode | null> = {
	default: null,
	pricing: "price",
	latency: "latency",
	throughput: "throughput",
	uptime: null,
};

const normalizeEndpointValue = (value: string | null | undefined) =>
	value ? value.toLowerCase().replace(/^\//, "").replace(/\//g, ".") : "";

/** Speech fields that depend on the model: Gemini and MiMo only return WAV (or PCM), and MiMo VoiceDesign is described in instructions instead of a voice. */
function speechExampleOptions(model: string): Record<string, string> {
	const provider = model.split("/")[0]?.toLowerCase();
	const wavOnly = provider === "google" || provider === "google-ai-studio" || provider === "xiaomi";
	return {
		response_format: wavOnly ? "wav" : "mp3",
		...(/voicedesign/i.test(model) ? { instructions: "A warm, calm voice with a steady pace." } : {}),
	};
}

/** The example voice for a speech model; MiMo VoiceDesign takes none (the instructions describe it). */
function resolveSpeechVoiceForModel(model: string): string | undefined {
	const provider = model.split("/")[0]?.toLowerCase();
	if (provider === "xiaomi") return /voicedesign/i.test(model) ? undefined : "mimo_default";
	if (provider === "google" || provider === "google-ai-studio") return "Kore";
	if (provider === "elevenlabs" || provider === "eleven-labs") return "rachel";
	return "alloy";
}

type TextEndpoint = "chat.completions" | "responses" | "messages";

function textEndpoint(normalized: string): TextEndpoint | null {
	if (normalized === "messages") return "messages";
	if (normalized === "responses") return "responses";
	if (!normalized || normalized === "chat.completions" || normalized === "text.generate") return "chat.completions";
	return null;
}

const WEATHER_TOOL = {
	name: "get_weather",
	description: "Get the current weather for a city.",
	parameters: {
		type: "object",
		properties: { city: { type: "string", description: "City name, e.g. Paris" } },
		required: ["city"],
	},
};
const TIME_TOOL = {
	name: "get_time",
	description: "Get the current local time in an IANA time zone.",
	parameters: {
		type: "object",
		properties: { tz: { type: "string", description: "IANA time zone, e.g. Europe/Paris" } },
		required: ["tz"],
	},
};
const INVOICE_TEXT = "Invoice INV-2291 from Acme Corp. Total due: USD 1080, payable within 30 days.";
const INVOICE_SCHEMA = {
	type: "object",
	properties: {
		vendor: { type: "string", description: "Company that issued the invoice" },
		invoice_number: { type: "string", description: "Invoice identifier" },
		total: { type: "number", description: "Total amount due" },
	},
};
const SUMMARY_SOURCE =
	"Phaseo routes each request to the best available provider for a model. It tracks latency, uptime and price for every provider, retries on another provider when one fails, and records usage and cost per request so teams can see where their spend goes.";

/**
 * ScaleDown task models need task-shaped requests: Extract requires a JSON schema,
 * Toolcall requires tools, Summarize takes the text to summarize, and Compress takes
 * context to shorten plus a question.
 */
function scaledownExamplePayload(normalized: string, model: string): Record<string, unknown> | null {
	const task = /^scaledown\/(summarize|extract|toolcall|compress)(?:-\d+)?$/i.exec(model.trim())?.[1]?.toLowerCase();
	const surface = textEndpoint(normalized);
	if (!task || !surface) return null;
	if (task === "compress") {
		// The context to shorten goes in the system prompt; the last user message is the question.
		const question = "How does Phaseo choose a provider?";
		const options = { scaledown: { rate: "auto" } };
		if (surface === "messages") {
			return { model, max_tokens: 1024, system: SUMMARY_SOURCE, messages: [{ role: "user", content: question }], provider_options: options };
		}
		if (surface === "responses") {
			return { model, instructions: SUMMARY_SOURCE, input: question, provider_options: options };
		}
		return {
			model,
			messages: [
				{ role: "system", content: SUMMARY_SOURCE },
				{ role: "user", content: question },
			],
			provider_options: options,
		};
	}
	if (task === "toolcall") {
		const question = "What's the weather in Paris right now?";
		if (surface === "messages") {
			return {
				model,
				max_tokens: 256,
				messages: [{ role: "user", content: question }],
				tools: [WEATHER_TOOL, TIME_TOOL].map(({ parameters, ...tool }) => ({ ...tool, input_schema: parameters })),
			};
		}
		if (surface === "responses") {
			return { model, input: question, tools: [WEATHER_TOOL, TIME_TOOL].map((tool) => ({ type: "function", ...tool })) };
		}
		return {
			model,
			messages: [{ role: "user", content: question }],
			tools: [WEATHER_TOOL, TIME_TOOL].map((tool) => ({ type: "function", function: tool })),
			tool_choice: "auto",
		};
	}
	if (task === "extract") {
		if (surface === "messages") {
			return {
				model,
				max_tokens: 1024,
				messages: [{ role: "user", content: INVOICE_TEXT }],
				output_config: { format: { type: "json_schema", schema: INVOICE_SCHEMA } },
			};
		}
		if (surface === "responses") {
			return { model, input: INVOICE_TEXT, text: { format: { type: "json_schema", name: "invoice", schema: INVOICE_SCHEMA } } };
		}
		return {
			model,
			messages: [{ role: "user", content: INVOICE_TEXT }],
			response_format: { type: "json_schema", json_schema: { name: "invoice", schema: INVOICE_SCHEMA } },
		};
	}
	const instruction = "Summarize in one sentence.";
	if (surface === "messages") {
		return { model, max_tokens: 256, system: instruction, messages: [{ role: "user", content: SUMMARY_SOURCE }] };
	}
	if (surface === "responses") {
		return { model, instructions: instruction, input: SUMMARY_SOURCE };
	}
	return {
		model,
		messages: [
			{ role: "system", content: instruction },
			{ role: "user", content: SUMMARY_SOURCE },
		],
	};
}

export function buildExamplePayload(
	endpoint: string | null | undefined,
	model: string,
) {
	const normalized = normalizeEndpointValue(endpoint);
	const scaledown = scaledownExamplePayload(normalized, model);
	if (scaledown) return scaledown;
	switch (normalized) {
		case "extractions":
		case "extraction.extract":
			return {
				model,
				input: "Invoice INV-2291. Total due: USD 1080. No purchase order is listed.",
				fields: {
					invoice_number: { type: "text" },
					total: { type: "number" },
					purchase_order: { type: "text" },
				},
			};
		case "responses":
			return {
				model,
				input: "Give me one fun fact about cURL.",
			};
		case "decisions":
		case "decisions.make":
		case "systemone":
		case "system.one":
		case "decision.make":
		case "typed.decisions":
			return {
				model,
				state: {
					customer_message: "I was charged twice and need help with a refund.",
					account_tier: "pro",
					days_waiting: 3,
				},
				questions: {
					department: {
						type: "choice",
						instructions: "Which team should handle this request?",
						criteria: {
							billing: "Payments, invoices, refunds, and duplicate charges.",
							support: "Product usage questions and troubleshooting.",
							sales: "Upgrades and new accounts.",
						},
					},
					is_urgent: {
						type: "noul",
						instructions: "Does this request require urgent handling?",
						criteria: {
							true: "The customer is blocked or the issue is time-sensitive.",
							false: "The request can follow the normal support queue.",
						},
					},
					customer_impact: {
						type: "score",
						instructions: "How severe is the customer impact?",
						criteria: [
							"No impact",
							"Minor inconvenience",
							"Significant impact",
							"Service blocked",
						],
					},
				},
			};
		case "messages":
			return {
				model,
				messages: [
					{ role: "user", content: "Summarize the latest Phaseo metrics." },
				],
				max_tokens: 256,
			};
		case "moderations":
		case "moderations.create":
			return {
				model,
				input: "Check this prompt for safety before routing downstream.",
			};
		case "embeddings":
			return {
				model,
				input: [
					"Route requests across providers with Phaseo.",
					"Monitor latency, throughput, and spend in real time.",
				],
			};
		case "image.generations":
		case "images.generations":
		case "images.generate":
			return {
				model,
				prompt: "Create a cinematic hero image of an AI observability dashboard lit by soft ambient light.",
				size: "1024x1024",
				quality: "high",
			};
		case "images.edits":
		case "images.edit":
		case "image.edits":
			return {
				model,
				prompt: "Add a warm sunset glow to the skyline.",
				image_url: "https://assets.phaseo.app/sample-image.png",
			};
		case "video.generations":
		case "video.generation": {
			// The model's own default length and size: the API rejects duration_seconds,
			// and each video model accepts different durations and sizes.
			const { duration, size } = getDefaultVideoRoomParams(model);
			return {
				model,
				prompt: "An engineer exploring a real-time operations room, charts updating smoothly, confident tone.",
				duration,
				size,
			};
		}
		case "music.generate":
			return {
				model,
				prompt: "Create a calm, futuristic ambient loop for a dashboard intro.",
				duration_seconds: 20,
			};
		case "audio.speech":
			return {
				model,
				...(resolveSpeechVoiceForModel(model) ? { voice: resolveSpeechVoiceForModel(model) } : {}),
				input: "Welcome to the Phaseo Gateway where latency, uptime, and pricing are in your control.",
				...speechExampleOptions(model),
			};
		case "audio.realtime":
			return {
				model,
				input: "Start a realtime voice session for live support.",
			};
		case "audio.transcriptions":
		case "audio.transcription":
			return {
				model,
				audio_url: "https://assets.phaseo.app/sample-audio.wav",
				language: "en",
			};
		case "audio.translations":
		case "audio.translation":
			return {
				model,
				audio_url: "https://assets.phaseo.app/sample-audio.wav",
				target_language: "en",
			};
		case "batch.create":
		case "batch":
			return {
				input_file_id: "file_abc123",
				endpoint: "/responses",
				completion_window: "24h",
			};
		case "parse":
			return {
				model,
				document: {
					type: "image_url",
					image_url: "https://cohere.com/favicon-32x32.png",
				},
				output_format: "markdown",
			};
		default:
			return {
				model,
				messages: [
					{ role: "system", content: "You are a helpful assistant." },
					{
						role: "user",
						content: "Give me one fun fact about cURL.",
					},
				],
			};
	}
}

export function resolveRoutingPreference(
	requestContext?: QuickstartRequestContext,
): QuickstartRoutingPreference | null {
	const sortKey = String(requestContext?.sort ?? "").trim().toLowerCase();
	if (!sortKey || !(sortKey in SORT_TO_ROUTING_MODE)) return null;

	const routingMode = SORT_TO_ROUTING_MODE[sortKey];
	if (routingMode) {
		return { routingMode };
	}

	if (sortKey === "uptime") {
		return { routingMode: null };
	}

	return null;
}

export function applyRoutingPreferenceToPayload(
	payload: Record<string, unknown>,
	preference: QuickstartRoutingPreference | null,
) {
	const effectiveSort = preference?.routingMode ?? null;
	if (!effectiveSort) return payload;

	return {
		...payload,
		provider: {
			sort: effectiveSort,
		},
	};
}

export const jsonToPythonLiteral = (json: string) => {
	const value = JSON.parse(json) as unknown;

	const format = (current: unknown, depth: number): string => {
		const indent = "  ".repeat(depth);
		const childIndent = "  ".repeat(depth + 1);

		if (current === null) return "None";
		if (typeof current === "boolean") return current ? "True" : "False";
		if (typeof current === "string") return JSON.stringify(current);
		if (typeof current === "number") return String(current);

		if (Array.isArray(current)) {
			if (current.length === 0) return "[]";
			return `[
${current.map((item) => `${childIndent}${format(item, depth + 1)}`).join(",\n")}
${indent}]`;
		}

		if (typeof current === "object") {
			const entries = Object.entries(current as Record<string, unknown>);
			if (entries.length === 0) return "{}";
			return `{
${entries
				.map(([key, item]) => `${childIndent}${JSON.stringify(key)}: ${format(item, depth + 1)}`)
				.join(",\n")}
${indent}}`;
		}

		return "None";
	};

	return format(value, 0);
};

export const buildStreamingDiff = (payloadJson: string) => {
	const lines = payloadJson.split("\n");
	const diffLines = lines.map((line) => ` ${line}`);
	const indentMatch = lines[1]?.match(/^\s*/);
	const indent = indentMatch ? indentMatch[0] : "  ";
	const insertIndex = lines.findIndex((line) => line.includes('"model"'));
	const targetIndex = insertIndex >= 0 ? insertIndex + 1 : 1;
	diffLines.splice(targetIndex, 0, `+${indent}"stream": true,`);
	return diffLines.join("\n");
};
