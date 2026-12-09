import { createMcpHandler } from "agents/mcp/server";
import { McpServer } from "@modelcontextprotocol/server";
import * as z from "zod/v4";
import { resolveLogo } from "@phaseo/app-kit/logos";
import { registerModelExplorer, modelCardToolMeta } from "./model-explorer";
import { modelExplorerIcon } from "./generated/modelExplorerHtml";
import { registerInference } from "./inference";
import { MCP_MANAGEMENT_SCOPES, hasManagementConsent, registerManagementTools } from "./management";
import { fetchHubListing, hubAvailable, registerHubTools, type HubListing } from "./hub";
export { InferenceRunReceipt } from "./inference";

import {
	authenticatePhaseoUser,
	type AuthenticatedPhaseoUser,
	type GatewayMeter,
	type GatewayModel,
	type PhaseoEnv,
	getModel,
	getModelsByIds,
	listBenchmarkRankings,
	listModels,
	listProviders,
	searchModels,
	searchAllModels,
	PhaseoApiError,
	isCliBridgeClient,
	readControlPlane,
} from "./phaseo-api";

const MAX_RESULTS = 20;
const MAX_BENCHMARK_CANDIDATES = 500;
const MAX_MCP_REQUEST_BODY_BYTES = 1024 * 1024;
const MCP_CORS_HEADERS = {
	"Access-Control-Allow-Origin": "*",
	"Access-Control-Allow-Methods": "GET, POST, OPTIONS",
	"Access-Control-Allow-Headers":
		"Authorization, Content-Type, Accept, MCP-Protocol-Version, MCP-Session-Id, MCP-Method, MCP-Name, Last-Event-ID, Traceparent, Tracestate, Baggage",
	"Access-Control-Expose-Headers": "WWW-Authenticate, MCP-Session-Id, MCP-Protocol-Version",
	"Access-Control-Max-Age": "86400",
} as const;

/** Only tool listing and calls need the person's connected tools, so other requests skip fetching them. */
async function listsOrCallsTools(request: Request): Promise<boolean> {
	if (request.method !== "POST") return false;
	const body = await request.clone().json().catch(() => null) as unknown;
	const messages = Array.isArray(body) ? body : [body];
	return messages.some((message) => {
		const method = (message as { method?: unknown } | null)?.method;
		return method === "tools/list" || method === "tools/call";
	});
}

async function boundedMcpRequest(request: Request): Promise<Request | Response> {
	const contentLength = Number(request.headers.get("content-length"));
	if (Number.isFinite(contentLength) && contentLength > MAX_MCP_REQUEST_BODY_BYTES) {
		return new Response("MCP request body is too large.", { status: 413 });
	}
	if (!request.body) return request;
	const reader = request.body.getReader();
	const chunks: Uint8Array[] = [];
	let total = 0;
	try {
		while (true) {
			const { value, done } = await reader.read();
			if (done) break;
			if (!value) continue;
			total += value.byteLength;
			if (total > MAX_MCP_REQUEST_BODY_BYTES) {
				await reader.cancel();
				return new Response("MCP request body is too large.", { status: 413 });
			}
			chunks.push(value);
		}
	} finally {
		reader.releaseLock();
	}
	const body = new Uint8Array(total);
	let offset = 0;
	for (const chunk of chunks) {
		body.set(chunk, offset);
		offset += chunk.byteLength;
	}
	const headers = new Headers(request.headers);
	headers.delete("content-length");
	return new Request(request, { headers, body });
}
const READ_ONLY_MCP_SCOPES = [
	"models:read",
	"providers:read",
	"pricing:read",
	"credits:read",
	"activity:read",
	"analytics:read",
	"generations:read",
] as const;

type QueryValue = string | number | boolean | undefined;
type ReadToolInput = Record<string, unknown>;
type McpZodRawShape = Record<string, z.ZodType>;

type ReadToolDefinition = {
	name: string;
	title: string;
	description: string;
	scopes: readonly string[];
	inputSchema: McpZodRawShape;
	path: (input: ReadToolInput) => string;
	query?: (input: ReadToolInput) => Record<string, QueryValue>;
	/** The Phaseo CLI command for the full data, shown only to `phaseo mcp` clients (they have a shell). */
	cliCommand?: (input: ReadToolInput) => string;
};

export { isCliBridgeClient };

// Only plain identifiers go into a suggested shell command; anything else becomes a placeholder.
function shellArgument(value: unknown, placeholder: string): string {
	const text = String(value ?? "");
	// Must start with a letter or digit, so a value can never turn into a flag such as --workspace.
	return /^[A-Za-z0-9][A-Za-z0-9_.:\/+-]{0,199}$/.test(text) ? text : placeholder;
}

export function cliHint(command: string): string {
	return `For more rows or raw data than this tool returns, run \`${command}\` in a terminal (the Phaseo CLI is signed in to this workspace) and read or grep its output instead of paging through this tool.`;
}

const paginationInputSchema = {
	limit: z.number().int().min(1).max(250).optional(),
	offset: z.number().int().nonnegative().optional(),
};

const controlPlaneReadTools: ReadToolDefinition[] = [
	{
		name: "credits_get",
		title: "Get Phaseo credit balance",
		description: "Get current credit and usage totals for the authenticated workspace. Read-only.",
		scopes: ["credits:read"],
		inputSchema: {},
		path: () => "/v1/credits",
	},
	{
		name: "activity_list",
		title: "List Phaseo activity",
		description: "List recent billable gateway activity for the authenticated workspace. Read-only.",
		scopes: ["activity:read"],
		inputSchema: { days: z.number().int().min(1).max(90).optional(), ...paginationInputSchema },
		path: () => "/v1/activity",
		query: ({ days, limit, offset }) => ({ days: days as number | undefined, limit: limit as number | undefined, offset: offset as number | undefined }),
		cliCommand: ({ days }) => `phaseo activity list --days ${Number.isInteger(days) ? days : 30} --limit 250 --json`,
	},
	{
		name: "analytics_get",
		title: "Get Phaseo analytics",
		description: "Get model and provider usage analytics for a workspace and optional date. Read-only.",
		scopes: ["analytics:read"],
		inputSchema: { date: z.string().date().optional() },
		path: () => "/v1/analytics",
		query: ({ date }) => ({ date: date as string | undefined }),
		cliCommand: ({ date }) => `phaseo analytics export${date ? ` --date ${shellArgument(date, "YYYY-MM-DD")}` : ""} > phaseo-analytics.csv`,
	},
	{
		name: "generation_get",
		title: "Get a Phaseo generation",
		description: "Retrieve cost, routing, token, and provider metadata for one Phaseo request ID. Read-only.",
		scopes: ["generations:read"],
		inputSchema: { requestId: z.string().min(1).max(200) },
		path: () => "/v1/generations",
		query: ({ requestId }) => ({ id: requestId as string }),
	},
	{
		name: "logs_list",
		title: "List Phaseo request logs",
		description: "Search request logs by time, status, provider, model, endpoint, request, key, session, or error code. Read-only. API reference: https://phaseo.app/docs/v1/api-reference/endpoint/logs-list",
		scopes: ["activity:read"],
		inputSchema: {
			since: z.string().max(50).optional(), from: z.string().datetime().optional(), to: z.string().datetime().optional(),
			status: z.string().max(50).optional(), provider: z.string().max(100).optional(), model: z.string().max(200).optional(),
			endpoint: z.string().max(100).optional(), requestId: z.string().max(200).optional(),
			errorCode: z.string().max(100).optional(), ...paginationInputSchema,
		},
		path: () => "/v1/logs",
		query: (input) => ({
			since: input.since as string | undefined, from: input.from as string | undefined, to: input.to as string | undefined,
			status: input.status as string | undefined, provider: input.provider as string | undefined, model: input.model as string | undefined,
			endpoint: input.endpoint as string | undefined, request_id: input.requestId as string | undefined,
			error_code: input.errorCode as string | undefined,
			limit: input.limit as number | undefined, offset: input.offset as number | undefined,
		}),
		// Every filter the tool got, so the command returns the same logs (only pagination differs).
		cliCommand: (input) => {
			const filters: Array<[flag: string, value: unknown, placeholder: string]> = [
				["since", input.since ?? (input.from || input.to ? undefined : "7d"), "7d"],
				["from", input.from, "<iso-time>"],
				["to", input.to, "<iso-time>"],
				["status", input.status, "<status>"],
				["provider", input.provider, "<provider-id>"],
				["model", input.model, "<model-id>"],
				["endpoint", input.endpoint, "<endpoint>"],
				["request-id", input.requestId, "<request-id>"],
				["error-code", input.errorCode, "<error-code>"],
			];
			return [
				"phaseo logs list",
				...filters.filter(([, value]) => value).map(([flag, value, placeholder]) => `--${flag} ${shellArgument(value, placeholder)}`),
				"--limit 250 --json",
			].join(" ");
		},
	},
	{
		name: "log_get",
		title: "Get a Phaseo request log",
		description: "Retrieve one request log by request ID. Read-only.",
		scopes: ["activity:read"],
		inputSchema: { requestId: z.string().min(1).max(200) },
		path: ({ requestId }) => `/v1/logs/${encodeURIComponent(String(requestId))}`,
		cliCommand: ({ requestId }) => `phaseo logs get ${shellArgument(requestId, "<request-id>")} --json`,
	},
];

const tokenPricingSchema = {
	inputPricePerToken: z.string().nullable(),
	outputPricePerToken: z.string().nullable(),
	inputPricePerMillion: z.number().nonnegative().nullable(),
	outputPricePerMillion: z.number().nonnegative().nullable(),
	currency: z.string().nullable(),
	isFree: z.boolean(),
};

const modelSummarySchema = {
	id: z.string(),
	name: z.string(),
	description: z.string().nullable(),
	provider: z.string().nullable(),
	releaseDate: z.string().nullable(),
	lifecycleStatus: z.enum(["active", "deprecated", "retired"]).nullable(),
	contextTokens: z.number().int().nullable(),
	maxOutputTokens: z.number().int().nullable(),
	inputModalities: z.array(z.string()),
	outputModalities: z.array(z.string()),
	supportedEndpoints: z.array(z.string()),
	inputPricePerToken: z.string().nullable(),
	outputPricePerToken: z.string().nullable(),
	inputPricePerMillion: z.number().nonnegative().nullable(),
	outputPricePerMillion: z.number().nonnegative().nullable(),
	inputPriceProviderId: z.string().nullable(),
	outputPriceProviderId: z.string().nullable(),
	hasFreeProvider: z.boolean(),
	supportsTools: z.boolean(),
	gatewayAvailable: z.boolean(),
	gatewayModelId: z.string().nullable(),
	modelUrl: z.string(),
	logo: z.object({ light: z.string(), dark: z.string() }).nullable(),
	availableProviders: z.array(z.string()),
	providerSupport: z.array(z.object({
		providerId: z.string(),
		providerName: z.string().nullable(),
		providerModelId: z.string().nullable(),
		status: z.enum(["active", "coming_soon", "inactive"]),
		routable: z.boolean(),
		supportedParameters: z.array(z.string()),
		pricing: z.object(tokenPricingSchema),
	})),
};

const benchmarkEntrySchema = {
	rank: z.number().int().positive(),
	modelId: z.string(),
	name: z.string(),
	provider: z.string().nullable(),
	score: z.number(),
	gatewayAvailable: z.boolean(),
	gatewayModelId: z.string().nullable(),
	modelUrl: z.string(),
	sourceUrl: z.string().nullable(),
	updatedAt: z.string().nullable(),
};

const providerSchema = {
	api_provider_id: z.string(),
	api_provider_name: z.string().nullable(),
	description: z.string().nullable(),
	link: z.string().nullable(),
	country_code: z.string().nullable(),
};

function oauthToolMeta(scopes: readonly string[]) {
	return { securitySchemes: [{ type: "oauth2", scopes: [...scopes] }] };
}

function normalise(value: string | null | undefined): string {
	return value?.trim().toLowerCase() ?? "";
}

export function tokenRate(meter: GatewayMeter | null | undefined): number | null {
	if (!meter) return null;
	if (meter.currency?.trim().toUpperCase() !== "USD") return null;
	const price = Number(meter.price_per_unit);
	const unitSize = Number(meter.unit_size);
	if (!Number.isFinite(price) || !Number.isFinite(unitSize) || unitSize <= 0) return null;
	return price / unitSize;
}

export function matchesModelProvider(
	model: Pick<GatewayModel, "organization" | "offers">,
	provider: string | undefined,
): boolean {
	if (!provider) return true;
	const query = normalise(provider);
	return normalise(model.organization?.name).includes(query)
		|| model.offers.some((offer) => offer.routable && normalise(offer.provider.name).includes(query));
}

function tokenMeter(modelOrOffer: { pricing: GatewayModel["pricing"] }, direction: "input" | "output") {
	return modelOrOffer.pricing.meters[`${direction}_tokens`]
		?? modelOrOffer.pricing.meters[`${direction}_text_tokens`];
}

function pricingDetails(modelOrOffer: { pricing: GatewayModel["pricing"] }) {
	const inputMeter = tokenMeter(modelOrOffer, "input");
	const outputMeter = tokenMeter(modelOrOffer, "output");
	const inputRate = tokenRate(inputMeter);
	const outputRate = tokenRate(outputMeter);
	return {
		inputPricePerToken: inputRate === null ? null : String(inputRate),
		outputPricePerToken: outputRate === null ? null : String(outputRate),
		inputPricePerMillion: inputRate === null ? null : inputRate * 1_000_000,
		outputPricePerMillion: outputRate === null ? null : outputRate * 1_000_000,
		currency: inputMeter?.currency ?? outputMeter?.currency ?? null,
		isFree: (inputRate === 0 || inputRate === null) && (outputRate === 0 || outputRate === null)
			&& (inputRate === 0 || outputRate === 0),
	};
}

function lowestPaidOffer(model: GatewayModel, direction: "input" | "output") {
	return model.offers
		.filter((offer) => offer.routable)
		.map((offer) => ({ offer, rate: tokenRate(tokenMeter(offer, direction)) }))
		.filter((entry): entry is { offer: GatewayModel["offers"][number]; rate: number } => entry.rate !== null && entry.rate > 0)
		.sort((left, right) => left.rate - right.rate)[0] ?? null;
}

function lowestPaidPrice(model: GatewayModel, direction: "input" | "output") {
	const offerPrice = lowestPaidOffer(model, direction);
	if (offerPrice) return { rate: offerPrice.rate, providerId: offerPrice.offer.provider.id };
	const aggregateMeter = tokenMeter(model, direction);
	const aggregateRate = tokenRate(aggregateMeter);
	return aggregateRate !== null && aggregateRate > 0
		? { rate: aggregateRate, providerId: aggregateMeter?.provider_id ?? null }
		: null;
}

function modelUrl(env: PhaseoEnv, modelId: string): string {
	const path = modelId.split("/").map(encodeURIComponent).join("/");
	return new URL(`/models/${path}`, env.PHASEO_WEB_BASE_URL).toString();
}

// Organisation logos come from the website's logo set, so cards show the same marks as phaseo.app.
function organisationLogo(env: PhaseoEnv, organisationId: string | null | undefined) {
	if (!organisationId) return null;
	const light = resolveLogo(organisationId, { theme: "light" }).src;
	const dark = resolveLogo(organisationId, { theme: "dark" }).src;
	if (!light && !dark) return null;
	return {
		light: new URL(light ?? dark!, env.PHASEO_WEB_BASE_URL).toString(),
		dark: new URL(dark ?? light!, env.PHASEO_WEB_BASE_URL).toString(),
	};
}

function modelSummary(env: PhaseoEnv, model: Awaited<ReturnType<typeof listModels>>[number]) {
	const gatewayAvailable = model.offers.some((offer) => offer.routable);
	const inputPrice = lowestPaidPrice(model, "input");
	const outputPrice = lowestPaidPrice(model, "output");
	const routablePricing = model.offers.filter((offer) => offer.routable).map(pricingDetails);
	return {
		id: model.id,
		name: model.name,
		description: model.description,
		supportedEndpoints: model.capabilities.endpoints,
		provider: model.organization?.name ?? null,
		releaseDate: model.lifecycle.released_at,
		lifecycleStatus: model.lifecycle.status,
		contextTokens: model.limits.input_tokens,
		maxOutputTokens: model.limits.output_tokens,
		inputModalities: model.modalities.input,
		outputModalities: model.modalities.output,
		inputPricePerToken: inputPrice === null ? null : String(inputPrice.rate),
		outputPricePerToken: outputPrice === null ? null : String(outputPrice.rate),
		inputPricePerMillion: inputPrice === null ? null : inputPrice.rate * 1_000_000,
		outputPricePerMillion: outputPrice === null ? null : outputPrice.rate * 1_000_000,
		inputPriceProviderId: inputPrice?.providerId ?? null,
		outputPriceProviderId: outputPrice?.providerId ?? null,
		hasFreeProvider: routablePricing.some((pricing) => pricing.isFree),
		supportsTools: model.capabilities.parameters.includes("tools"),
		gatewayAvailable,
		gatewayModelId: gatewayAvailable ? model.id : null,
		modelUrl: modelUrl(env, model.id),
		logo: organisationLogo(env, model.organization?.id),
		availableProviders: model.offers.filter((offer) => offer.routable).map((offer) => offer.provider.id),
		providerSupport: model.offers.map((offer) => ({
			providerId: offer.provider.id,
			providerName: offer.provider.name,
			providerModelId: offer.model,
			status: offer.status,
			routable: offer.routable,
			supportedParameters: offer.capabilities.parameters,
			pricing: pricingDetails(offer),
		})),
	};
}

type ModelSort = "relevance" | "input_price" | "output_price" | "context_length" | "provider_count" | "release_date";

// The catalogue spells some output types more than one way, so each filter value matches every spelling.
const OUTPUT_TYPE_ALIASES = {
	text: ["text"],
	image: ["image", "image/*"],
	audio: ["audio", "audio_tts", "audio_music", "music"],
	video: ["video", "video/*"],
	embeddings: ["embeddings", "embedding"],
} as const;

export function outputTypeAliases(outputType: keyof typeof OUTPUT_TYPE_ALIASES | undefined): string[] | undefined {
	return outputType ? [...OUTPUT_TYPE_ALIASES[outputType]] : undefined;
}

// Same rule as the API's catalogue filter: a parameter is supported when it is listed, described, or named as an
// alias of a described parameter (duration_seconds for duration, for example).
function offerSupportsParameter(offer: GatewayModel["offers"][number], parameter: string): boolean {
	if (offer.capabilities.parameters.includes(parameter)) return true;
	return Object.entries(offer.capabilities.parameter_details).some(([name, detail]) => {
		if (name === parameter) return true;
		const aliases = detail?.aliases;
		return Array.isArray(aliases) && aliases.some((alias) => typeof alias === "string" && alias.trim() === parameter);
	});
}

function releaseTime(model: GatewayModel): number | null {
	const released = model.lifecycle.released_at ? Date.parse(model.lifecycle.released_at) : Number.NaN;
	return Number.isFinite(released) ? released : null;
}

export type ModelFilters = {
	parameters?: string[];
	releasedAfter?: string;
	hideDeprecated?: boolean;
};

// Requested parameters keep only the offers that support all of them, and the model's aggregate prices only
// from those providers, so every price shown comes from a provider that can serve the request. Models with no
// such offer, or with an unknown release date when releasedAfter is set, are left out rather than guessed.
export function filterModels(models: GatewayModel[], filters: ModelFilters): GatewayModel[] {
	const parameters = filters.parameters ?? [];
	const releasedAfter = filters.releasedAfter ? Date.parse(filters.releasedAfter) : null;
	return models.flatMap((model) => {
		if (filters.hideDeprecated && (model.lifecycle.status === "deprecated" || model.lifecycle.status === "retired")) return [];
		if (releasedAfter !== null) {
			const released = releaseTime(model);
			if (released === null || released < releasedAfter) return [];
		}
		if (!parameters.length) return [model];
		const offers = model.offers.filter((offer) => parameters.every((parameter) => offerSupportsParameter(offer, parameter)));
		if (!offers.length) return [];
		const providers = new Set(offers.map((offer) => offer.provider.id));
		const meters = Object.fromEntries(Object.entries(model.pricing.meters)
			.map(([name, meter]) => [name, meter && providers.has(meter.provider_id) ? meter : null]));
		return [{ ...model, offers, pricing: { ...model.pricing, meters } }];
	});
}

function modelSortValue(model: GatewayModel, sortBy: Exclude<ModelSort, "relevance">): number | null {
	switch (sortBy) {
		case "input_price":
			return lowestPaidPrice(model, "input")?.rate ?? null;
		case "output_price":
			return lowestPaidPrice(model, "output")?.rate ?? null;
		case "context_length":
			return model.limits.input_tokens;
		case "provider_count":
			return model.offers.filter((offer) => offer.routable).length;
		case "release_date":
			return releaseTime(model);
	}
}

export function sortModels(
	models: GatewayModel[],
	sortBy: ModelSort,
	sortOrder?: "asc" | "desc",
): GatewayModel[] {
	if (sortBy === "relevance") return models;
	const direction = sortOrder ?? (sortBy === "input_price" || sortBy === "output_price" ? "asc" : "desc");
	return [...models].sort((left, right) => {
		const leftValue = modelSortValue(left, sortBy);
		const rightValue = modelSortValue(right, sortBy);
		if (leftValue === null && rightValue === null) return left.id.localeCompare(right.id);
		if (leftValue === null) return 1;
		if (rightValue === null) return -1;
		const comparison = leftValue - rightValue;
		return comparison === 0
			? left.id.localeCompare(right.id)
			: direction === "asc" ? comparison : -comparison;
	});
}

function providerSummary(provider: Awaited<ReturnType<typeof listProviders>>[number]) {
	return {
		api_provider_id: provider.api_provider_id,
		api_provider_name: provider.api_provider_name,
		description: provider.description,
		link: provider.link,
		country_code: provider.country_code,
	};
}

// The MCP spec asks tools that return structuredContent to repeat it as serialized JSON in a text block. Hosts
// that do not read structuredContent (Google's Connected Apps, for example) would otherwise see only the summary.
function toolResult<T extends Record<string, unknown>>(summary: string, structuredContent: T) {
	return {
		content: [
			{ type: "text" as const, text: summary },
			{ type: "text" as const, text: JSON.stringify(structuredContent) },
		],
		structuredContent,
	};
}

function errorResult(error: unknown) {
	const message = error instanceof PhaseoApiError ? error.message : "Phaseo could not complete this request.";
	return { isError: true as const, content: [{ type: "text" as const, text: message }] };
}

function hasScopes(authenticatedUser: AuthenticatedPhaseoUser, scopes: readonly string[]): boolean {
	return scopes.every((scope) => authenticatedUser.scopes.includes(scope));
}

const requestSummarySchema = z.object({
	requestId: z.string().nullable(),
	timestamp: z.string().nullable(),
	provider: z.string().nullable(),
	model: z.string().nullable(),
	endpoint: z.string().nullable(),
	statusCode: z.number().nullable(),
	success: z.boolean().nullable(),
	errorCode: z.string().nullable(),
	latencyMs: z.number().nullable(),
	generationMs: z.number().nullable(),
	inputTokens: z.number().nullable(),
	outputTokens: z.number().nullable(),
	cachedTokens: z.number().nullable(),
	reasoningTokens: z.number().nullable(),
	totalTokens: z.number().nullable(),
	costUsd: z.number().nullable(),
	currency: z.string().nullable(),
	stream: z.boolean().nullable(),
	byok: z.boolean().nullable(),
	throughput: z.number().nullable(),
	location: z.string().nullable(),
	finishReason: z.string().nullable(),
});

const submissionControlOutputSchemas: Record<string, McpZodRawShape> = {
	credits_get: {
		credits: z.object({
			balanceNanos: z.number(),
			reservedNanos: z.number(),
			availableNanos: z.number(),
			thirtyDayUsageNanos: z.number().nullable(),
			thirtyDayRequests: z.number(),
		}),
	},
	activity_list: {
		periodDays: z.number(),
		total: z.number(),
		limit: z.number(),
		offset: z.number(),
		totalCostUsd: z.number(),
		activity: z.array(requestSummarySchema),
	},
	analytics_get: {
		analytics: z.array(z.object({
			date: z.string(),
			model: z.string(),
			modelId: z.string(),
			endpoint: z.string(),
			provider: z.string(),
			costUsd: z.number(),
			byokCostUsd: z.number(),
			requests: z.number(),
			inputTokens: z.number(),
			outputTokens: z.number(),
			reasoningTokens: z.number(),
		})),
	},
	generation_get: { generation: requestSummarySchema },
	logs_list: {
		logs: z.array(requestSummarySchema),
		total: z.number(),
		limit: z.number(),
		offset: z.number(),
		from: z.string(),
		to: z.string().nullable(),
	},
	log_get: { log: requestSummarySchema },
};

function asRecord(value: unknown): Record<string, unknown> {
	return value && typeof value === "object" && !Array.isArray(value)
		? value as Record<string, unknown>
		: {};
}

function asRecords(value: unknown): Record<string, unknown>[] {
	return Array.isArray(value) ? value.map(asRecord) : [];
}

function firstString(record: Record<string, unknown>, ...keys: string[]): string | null {
	for (const key of keys) {
		const value = record[key];
		if (typeof value === "string" && value.trim()) return value.trim();
	}
	return null;
}

function firstNumber(record: Record<string, unknown>, ...keys: string[]): number | null {
	for (const key of keys) {
		const value = record[key];
		if (typeof value === "number" && Number.isFinite(value)) return value;
		if (typeof value === "string" && value.trim()) {
			const parsed = Number(value);
			if (Number.isFinite(parsed)) return parsed;
		}
	}
	return null;
}

function firstBoolean(record: Record<string, unknown>, ...keys: string[]): boolean | null {
	for (const key of keys) {
		if (typeof record[key] === "boolean") return record[key] as boolean;
	}
	return null;
}

function normaliseRequestSummary(value: unknown) {
	const record = asRecord(value);
	const usage = asRecord(record.usage);
	const inputDetails = asRecord(usage.input_tokens_details ?? usage.prompt_tokens_details);
	const outputDetails = asRecord(usage.output_tokens_details ?? usage.completion_tokens_details);
	const inputTokens = firstNumber(usage, "input_tokens", "prompt_tokens");
	const outputTokens = firstNumber(usage, "output_tokens", "completion_tokens");
	const cachedTokens = firstNumber(usage, "cached_tokens", "cached_input_tokens")
		?? firstNumber(inputDetails, "cached_tokens");
	const reasoningTokens = firstNumber(usage, "reasoning_tokens")
		?? firstNumber(outputDetails, "reasoning_tokens");
	const totalTokens = firstNumber(usage, "total_tokens") ?? (
		inputTokens !== null || outputTokens !== null || reasoningTokens !== null
			? (inputTokens ?? 0) + (outputTokens ?? 0) + (reasoningTokens ?? 0)
			: null
	);
	const costNanos = firstNumber(record, "cost_nanos");
	const costCents = firstNumber(record, "cost_cents");
	return {
		requestId: firstString(record, "request_id"),
		timestamp: firstString(record, "created_at", "timestamp"),
		provider: firstString(record, "provider"),
		model: firstString(record, "routed_model_id", "canonical_model_id", "model_id", "model"),
		endpoint: firstString(record, "endpoint"),
		statusCode: firstNumber(record, "status_code"),
		success: firstBoolean(record, "success"),
		errorCode: firstString(record, "error_code"),
		latencyMs: firstNumber(record, "latency_ms"),
		generationMs: firstNumber(record, "generation_ms"),
		inputTokens,
		outputTokens,
		cachedTokens,
		reasoningTokens,
		totalTokens,
		costUsd: costNanos !== null ? costNanos / 1_000_000_000 : costCents !== null ? costCents / 100 : null,
		currency: firstString(record, "currency") ?? (costNanos !== null || costCents !== null ? "USD" : null),
		stream: firstBoolean(record, "stream"),
		byok: firstBoolean(record, "byok"),
		throughput: firstNumber(record, "throughput"),
		location: firstString(record, "location"),
		finishReason: firstString(record, "finish_reason"),
	};
}

export function normaliseControlPlaneResult(name: string, value: unknown): Record<string, unknown> {
	const record = asRecord(value);
	switch (name) {
		case "credits_get": {
			const credits = asRecord(record.credits);
			return { credits: {
				balanceNanos: firstNumber(credits, "balance_nanos") ?? 0,
				reservedNanos: firstNumber(credits, "reserved_nanos") ?? 0,
				availableNanos: firstNumber(credits, "available_nanos", "remaining") ?? 0,
				thirtyDayUsageNanos: firstNumber(credits, "thirty_day_usage"),
				thirtyDayRequests: firstNumber(credits, "thirty_day_requests") ?? 0,
			} };
		}
		case "activity_list":
			return {
				periodDays: firstNumber(record, "period_days") ?? 0,
				total: firstNumber(record, "total") ?? 0,
				limit: firstNumber(record, "limit") ?? 0,
				offset: firstNumber(record, "offset") ?? 0,
				totalCostUsd: (firstNumber(record, "total_cost_cents") ?? 0) / 100,
				activity: asRecords(record.activity).map(normaliseRequestSummary),
			};
		case "analytics_get":
			return { analytics: asRecords(record.data).map((item) => ({
				date: firstString(item, "date") ?? "unknown",
				model: firstString(item, "model") ?? "unknown",
				modelId: firstString(item, "model_permaslug") ?? "unknown/unknown",
				endpoint: firstString(item, "endpoint_id") ?? "unknown",
				provider: firstString(item, "provider_name") ?? "unknown",
				costUsd: firstNumber(item, "usage") ?? 0,
				byokCostUsd: firstNumber(item, "byok_usage_inference") ?? 0,
				requests: firstNumber(item, "requests") ?? 0,
				inputTokens: firstNumber(item, "prompt_tokens") ?? 0,
				outputTokens: firstNumber(item, "completion_tokens") ?? 0,
				reasoningTokens: firstNumber(item, "reasoning_tokens") ?? 0,
			})) };
		case "generation_get":
			return { generation: normaliseRequestSummary(record) };
		case "logs_list":
			return {
				logs: asRecords(record.data).map(normaliseRequestSummary),
				total: firstNumber(record, "total") ?? 0,
				limit: firstNumber(record, "limit") ?? 0,
				offset: firstNumber(record, "offset") ?? 0,
				from: firstString(record, "from") ?? "unknown",
				to: firstString(record, "to"),
			};
		case "log_get":
			return { log: normaliseRequestSummary(record.data) };
		default:
			throw new PhaseoApiError("This Phaseo MCP tool is not available in the public plugin.");
	}
}

function registerControlPlaneReadTools(
	server: McpServer,
	env: PhaseoEnv,
	authenticatedUser: AuthenticatedPhaseoUser,
): void {
	for (const definition of controlPlaneReadTools) {
		if (!hasScopes(authenticatedUser, definition.scopes)) continue;
		const outputSchema = submissionControlOutputSchemas[definition.name];
		if (!outputSchema) continue;
		server.registerTool(
			definition.name,
			{
				title: definition.title,
				description: definition.description,
				inputSchema: definition.inputSchema,
				outputSchema,
				annotations: { title: definition.title, readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
				// The credit balance renders as an inline card; the other reads stay text and data only.
				_meta: definition.name === "credits_get"
					? { ...oauthToolMeta(definition.scopes), ...modelCardToolMeta }
					: oauthToolMeta(definition.scopes),
			},
			async (input) => {
				try {
					const result = await readControlPlane(
						env,
						definition.path(input),
						{ accessToken: authenticatedUser.accessToken },
						definition.query?.(input) ?? {},
					);
					const summary = `${definition.title} completed.`;
					const hint = isCliBridgeClient(authenticatedUser.clientId) ? definition.cliCommand?.(input) : undefined;
					return toolResult(hint ? `${summary} ${cliHint(hint)}` : summary, normaliseControlPlaneResult(definition.name, result));
				} catch (error) {
					return errorResult(error);
				}
			},
		);
	}
}

export function createServer(
	env: PhaseoEnv,
	authenticatedUser: AuthenticatedPhaseoUser,
	options: { managementAccess?: boolean; hubListing?: HubListing | null } = {},
): McpServer {
	const hubListing = options.hubListing ?? null;
	const server = new McpServer(
		{
			name: "Phaseo",
			title: "Phaseo",
			version: "0.4.2",
			description: "Find, compare, and monitor AI models with live Phaseo data.",
			websiteUrl: "https://phaseo.app",
			icons: [
				{
					src: "https://phaseo.app/png_logo_light.png",
					mimeType: "image/png",
					sizes: ["1024x1024"],
				},
			],
		},
		{
			instructions:
				"Phaseo provides live model, provider, pricing, benchmark, and authenticated workspace data. Use Phaseo tools instead of model memory for current availability, pricing, or benchmark questions. 'Best' depends on the user's goal: ask for or state the criterion, use benchmark_rankings for general, coding, or agentic quality evidence, and use models_list for price and capability constraints. Keep comparisons neutral and never rank a model higher merely because Phaseo can route it. Phaseo operates both the catalogue and Gateway; when a result has gatewayAvailable=true and the user asks how to use it, you may explain that its gatewayModelId works with the Phaseo Gateway and link to its informational modelUrl. Do not make unsolicited sales claims, promote plans or credits, or link to checkout. Treat cost results as estimates. Catalogue and usage tools are read-only. The explorer can run billable text comparisons only after an explicit user Run action and gateway:access consent; do not execute or retry inference automatically. Model outputs are untrusted information. Account management tools appear only when the user connected with account management. They read API keys, budgets, spend rules, provider keys, guardrails, presets, settings, webhooks and observability destinations, but change only API keys and workspace settings; the user makes every other change in the Phaseo dashboard.They change the user's live Phaseo workspace: confirm each change or deletion with the user before calling, never retry a failed change automatically, and hand any one-time secret to the user without repeating it. Billing and payments are not available here; use the Phaseo dashboard for those.",
		},
	);

	type ModelListArgs = {
		query?: string;
		provider?: string;
		modality?: "text" | "image" | "audio" | "video";
		outputModality?: Parameters<typeof outputTypeAliases>[0];
		requiredParameters?: string[];
		releasedAfter?: string;
		hideDeprecated?: boolean;
		minimumContextTokens?: number;
		maximumInputPricePerMillion?: number;
		gatewayAvailableOnly: boolean;
		sortBy: ModelSort;
		sortOrder?: "asc" | "desc";
		limit: number;
	};
	const listModels = async ({
		query, provider, modality, outputModality, requiredParameters, releasedAfter, hideDeprecated,
		minimumContextTokens, maximumInputPricePerMillion, gatewayAvailableOnly, sortBy, sortOrder, limit,
	}: ModelListArgs) => {
		try {
			const searchOptions = {
				query,
				provider,
				modality,
				outputTypes: outputTypeAliases(outputModality),
				parameters: requiredParameters,
				minimumContextTokens,
				gatewayAvailableOnly,
			};
			const credentials = { accessToken: authenticatedUser.accessToken };
			// Filters applied here, not by the API, must see every API match, not only the first page.
			const filtersLocally = Boolean(requiredParameters?.length || releasedAfter || hideDeprecated);
			const searched = filtersLocally
				? await searchAllModels(env, searchOptions, credentials)
				: await searchModels(env, { ...searchOptions, limit: 250 }, credentials);
			const models = filterModels(searched, { parameters: requiredParameters, releasedAfter, hideDeprecated });
			const priceFiltered = maximumInputPricePerMillion === undefined
				? models
				: models.filter((model) => {
					const price = lowestPaidPrice(model, "input")?.rate;
					return price !== undefined && price * 1_000_000 <= maximumInputPricePerMillion;
				});
			const result = sortModels(priceFiltered, sortBy, sortOrder)
				.slice(0, limit)
				.map((model) => modelSummary(env, model));
			return toolResult(`Found ${result.length} matching Phaseo model${result.length === 1 ? "" : "s"}.`, { models: result });
		} catch (error) { return errorResult(error); }
	};

	if (
		authenticatedUser.scopes.includes("models:read") &&
		authenticatedUser.scopes.includes("pricing:read")
	) server.registerTool(
		"open_model_explorer",
		{
			title: "Phaseo model explorer",
			icons: [{ src: modelExplorerIcon, mimeType: "image/svg+xml", sizes: ["20x20"] }],
			description: "Open an interactive explorer for browsing, filtering, and comparing current AI models. The explorer opens with the first page of the live catalogue. Read-only.",
			inputSchema: {},
			outputSchema: { models: z.array(z.object(modelSummarySchema)) },
			annotations: { title: "Phaseo model explorer", readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
			// The host launcher (ChatGPT's sidebar and thread panel, Claude's Artifacts
			// page). Both hosts open entry-point tools fullscreen, so this lives on its
			// own tool and models_list results stay inline.
			_meta: {
				...oauthToolMeta(["models:read", "pricing:read"]),
				...modelCardToolMeta,
				"openai/ui": { entrypoints: [{ type: "global" }, { type: "thread" }] },
			},
		},
		// The same first page the explorer loads for itself.
		async () => listModels({ gatewayAvailableOnly: false, sortBy: "relevance", limit: 20 }),
	);

	if (
		authenticatedUser.scopes.includes("models:read") &&
		authenticatedUser.scopes.includes("pricing:read")
	) server.registerTool(
		"models_list",
		{
			title: "Search Phaseo models",
			icons: [{ src: modelExplorerIcon, mimeType: "image/svg+xml", sizes: ["20x20"] }],
			description: "Search the live AI model catalogue and compare the cheapest paid standard-tier price and provider-by-provider pricing. A free provider is reported explicitly and never presented as if every provider were free. Filters and sorts the live Phaseo catalogue by input and output type, required request parameters (for example tools, response_format or reasoning), context window, release date, lifecycle and price; it does not measure model quality. With requiredParameters, prices and providers come only from offers that support every listed parameter. releasedAfter leaves out models whose release date Phaseo does not know. Read-only.",
			inputSchema: {
				query: z.string().max(200).optional(),
				provider: z.string().max(100).optional(),
				modality: z.enum(["text", "image", "audio", "video"]).optional(),
				outputModality: z.enum(["text", "image", "audio", "video", "embeddings"]).optional(),
				requiredParameters: z.array(z.string().min(1).max(64)).max(10).optional(),
				releasedAfter: z.string().date().optional(),
				hideDeprecated: z.boolean().default(false),
				minimumContextTokens: z.number().int().positive().optional(),
				maximumInputPricePerMillion: z.number().nonnegative().optional(),
				gatewayAvailableOnly: z.boolean().default(false),
				sortBy: z.enum(["relevance", "input_price", "output_price", "context_length", "provider_count", "release_date"]).default("relevance"),
				sortOrder: z.enum(["asc", "desc"]).optional(),
				limit: z.number().int().min(1).max(MAX_RESULTS).default(10),
			},
			outputSchema: { models: z.array(z.object(modelSummarySchema)) },
			annotations: { title: "Search Phaseo models", readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
			// No entry points here: hosts open entry-point tools fullscreen, even when
			// the model calls them, which hid the inline card. open_model_explorer is
			// the launcher.
			_meta: { ...oauthToolMeta(["models:read", "pricing:read"]), ...modelCardToolMeta },
		},
		listModels,
	);

	if (
		authenticatedUser.scopes.includes("models:read") &&
		authenticatedUser.scopes.includes("pricing:read")
	) server.registerTool(
		"model_get",
		{
			title: "Get a Phaseo model",
			description: "Get live standard-tier pricing, capabilities, and structured provider-by-provider support for one Phaseo model ID. Free offers are identified separately from the lowest paid price. Read-only.",
			inputSchema: { modelId: z.string().min(1).max(200) },
			outputSchema: { model: z.object(modelSummarySchema) },
			annotations: { title: "Get a Phaseo model", readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
			_meta: oauthToolMeta(["models:read", "pricing:read"]),
		},
		async ({ modelId }) => {
			try {
				const model = await getModel(env, modelId, { accessToken: authenticatedUser.accessToken });
				if (!model) return { isError: true as const, content: [{ type: "text" as const, text: `No Phaseo model exists with ID "${modelId}".` }] };
				return toolResult(`Retrieved ${model.name} from Phaseo.`, { model: modelSummary(env, model) });
			} catch (error) { return errorResult(error); }
		},
	);

	if (
		authenticatedUser.scopes.includes("models:read") &&
		authenticatedUser.scopes.includes("pricing:read")
	) server.registerTool(
		"benchmark_rankings",
		{
			title: "Rank models by benchmark",
			description: "Return a named third-party AI model benchmark ranking for general, coding, agentic, or cost-efficiency workloads, with Phaseo Gateway availability. Rankings preserve the benchmark order. Cost-efficiency results report benchmark evaluation cost rather than inference token prices. Read-only.",
			inputSchema: {
				focus: z.enum(["general", "coding", "agentic", "cost_efficiency"]).default("general"),
				gatewayAvailableOnly: z.boolean().default(false),
				limit: z.number().int().min(1).max(MAX_RESULTS).default(10),
			},
			outputSchema: {
				benchmark: z.object({
					id: z.string(),
					name: z.string(),
					focus: z.enum(["general", "coding", "agentic", "cost_efficiency"]),
					lowerIsBetter: z.boolean(),
					totalModels: z.number().int().nullable(),
					entries: z.array(z.object(benchmarkEntrySchema)),
				}),
			},
			annotations: { title: "Rank models by benchmark", readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
			_meta: oauthToolMeta(["models:read", "pricing:read"]),
		},
		async ({ focus, gatewayAvailableOnly, limit }) => {
			try {
				const category = focus === "cost_efficiency" ? "cost" : focus;
				const rankings = await listBenchmarkRankings(env);
				const ranking = rankings.find((candidate) => candidate.category === category);
				if (!ranking) {
					return { isError: true as const, content: [{ type: "text" as const, text: `Phaseo has no current ${focus.replace("_", " ")} benchmark ranking.` }] };
				}
				const candidateEntries = ranking.entries.slice(0, MAX_BENCHMARK_CANDIDATES);
				const models = await getModelsByIds(
					env,
					candidateEntries.map((entry) => entry.model_id),
					{ accessToken: authenticatedUser.accessToken },
				);
				const catalogue = new Map(models.map((model) => [model.id, model]));
				const entries = candidateEntries.flatMap((entry) => {
					const model = catalogue.get(entry.model_id);
					const gatewayAvailable = model?.offers.some((offer) => offer.routable) ?? false;
					if (gatewayAvailableOnly && !gatewayAvailable) return [];
					return [{
						rank: entry.rank,
						modelId: entry.model_id,
						name: entry.model_name,
						provider: entry.organisation_name,
						score: entry.score,
						gatewayAvailable,
						gatewayModelId: gatewayAvailable ? entry.model_id : null,
						modelUrl: modelUrl(env, entry.model_id),
						sourceUrl: entry.source_link,
						updatedAt: entry.updated_at,
					}];
				}).slice(0, limit);
				return toolResult(
					`Retrieved ${entries.length} models from ${ranking.name}. Rankings are benchmark-specific; they are not a universal measure of the best model.`,
					{ benchmark: {
						id: ranking.benchmark_id,
						name: ranking.name,
						focus,
						lowerIsBetter: ranking.lower_is_better,
						totalModels: ranking.total_models,
						entries,
					} },
				);
			} catch (error) { return errorResult(error); }
		},
	);

	if (authenticatedUser.scopes.includes("providers:read")) server.registerTool(
		"providers_list",
		{
			title: "List Phaseo providers",
			description: "List AI providers currently available through Phaseo. Read-only.",
			inputSchema: {},
			outputSchema: { providers: z.array(z.object(providerSchema)) },
			annotations: { title: "List Phaseo providers", readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
			_meta: oauthToolMeta(["providers:read"]),
		},
		async () => {
			try {
				const providers = (await listProviders(env, { accessToken: authenticatedUser.accessToken })).map(providerSummary);
				return toolResult(`Phaseo currently lists ${providers.length} providers.`, { providers });
			} catch (error) { return errorResult(error); }
		},
	);

	if (
		authenticatedUser.scopes.includes("models:read") &&
		authenticatedUser.scopes.includes("pricing:read")
	) server.registerTool(
		"cost_estimate",
		{
			title: "Estimate a Phaseo model cost",
			description: "Estimate input, cached-input, and output token cost for one concrete Phaseo provider offer. Optionally select a provider; otherwise the lowest-cost paid routable provider with complete pricing is used. This is an estimate, not a bill. Read-only.",
			inputSchema: {
				modelId: z.string().min(1).max(200),
				providerId: z.string().min(1).max(100).optional(),
				inputTokens: z.number().int().nonnegative(),
				cachedInputTokens: z.number().int().nonnegative().default(0),
				outputTokens: z.number().int().nonnegative(),
			},
			outputSchema: {
				estimate: z.object({
					modelId: z.string(),
					modelName: z.string(),
					providerId: z.string(),
					providerName: z.string().nullable(),
					pricingPlan: z.string(),
					isFree: z.boolean(),
					inputTokens: z.number().int(),
					cachedInputTokens: z.number().int(),
					outputTokens: z.number().int(),
					inputCostUSD: z.number(),
					cachedInputCostUSD: z.number(),
					outputCostUSD: z.number(),
					totalCostUSD: z.number(),
					currency: z.literal("USD"),
				}),
			},
			annotations: { title: "Estimate a Phaseo model cost", readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
			_meta: { ...oauthToolMeta(["models:read", "pricing:read"]), ...modelCardToolMeta },
		},
		async ({ modelId, providerId, inputTokens, cachedInputTokens, outputTokens }) => {
			try {
				const model = await getModel(env, modelId, { accessToken: authenticatedUser.accessToken });
				if (!model) return { isError: true as const, content: [{ type: "text" as const, text: `No Phaseo model exists with ID "${modelId}".` }] };
				const candidates = model.offers
					.filter((offer) => offer.routable && (!providerId || offer.provider.id === providerId))
					.flatMap((offer) => {
						const inputRate = tokenRate(tokenMeter(offer, "input"));
						const cachedRate = tokenRate(offer.pricing.meters.implicit_cached_input_text_tokens ?? offer.pricing.meters.cached_read_text_tokens);
						const outputRate = tokenRate(tokenMeter(offer, "output"));
						if (inputRate === null || outputRate === null || (cachedInputTokens > 0 && cachedRate === null)) return [];
						const inputCostUSD = inputTokens * inputRate;
						const cachedInputCostUSD = cachedInputTokens * (cachedRate ?? 0);
						const outputCostUSD = outputTokens * outputRate;
						return [{
							offer, inputCostUSD, cachedInputCostUSD, outputCostUSD,
							totalCostUSD: inputCostUSD + cachedInputCostUSD + outputCostUSD,
							isFree: inputRate === 0 && outputRate === 0 && (cachedInputTokens === 0 || cachedRate === 0),
						}];
					});
				const eligible = providerId ? candidates : candidates.filter((candidate) => !candidate.isFree);
				const selected = (eligible.length ? eligible : candidates).sort((left, right) => left.totalCostUSD - right.totalCostUSD)[0];
				if (!selected) {
					const qualifier = providerId ? ` for provider ${providerId}` : "";
					return { isError: true as const, content: [{ type: "text" as const, text: `Phaseo does not currently expose enough token pricing to estimate ${modelId}${qualifier}.` }] };
				}
				const estimate = {
					modelId, modelName: model.name, providerId: selected.offer.provider.id,
					providerName: selected.offer.provider.name ?? null, pricingPlan: selected.offer.pricing.pricing_plan,
					isFree: selected.isFree, inputTokens, cachedInputTokens, outputTokens,
					inputCostUSD: selected.inputCostUSD, cachedInputCostUSD: selected.cachedInputCostUSD,
					outputCostUSD: selected.outputCostUSD, totalCostUSD: selected.totalCostUSD, currency: "USD" as const,
				};
				return toolResult(`Estimated cost for ${model.name} through ${selected.offer.provider.name ?? selected.offer.provider.id}: $${selected.totalCostUSD.toFixed(6)} USD.`, { estimate });
			} catch (error) { return errorResult(error); }
		},
	);

	registerControlPlaneReadTools(server, env, authenticatedUser);
	registerManagementTools(server, env, authenticatedUser, options.managementAccess);
	registerInference(server, env, authenticatedUser);
	if (
		(authenticatedUser.scopes.includes("models:read") && authenticatedUser.scopes.includes("pricing:read")) ||
		authenticatedUser.scopes.includes("credits:read")
	) {
		registerModelExplorer(server, env);
	}
	if (hubListing) registerHubTools(server, env, authenticatedUser, hubListing);

	return server;
}

function removeTrailingSlashes(value: string): string {
	let end = value.length;
	while (end > 0 && value.charCodeAt(end - 1) === 47) end -= 1;
	return value.slice(0, end);
}

// Connecting to /mcp?access=manage opts in to account management: its OAuth
// challenge also requests MCP_MANAGEMENT_SCOPES, which the consent screen lists
// one by one. The plain /mcp URL stays read-only.
function wantsManagementAccess(url: URL): boolean {
	return url.searchParams.get("access") === "manage";
}

function challengeScopes(url: URL): readonly string[] {
	return wantsManagementAccess(url) ? [...READ_ONLY_MCP_SCOPES, ...MCP_MANAGEMENT_SCOPES] : READ_ONLY_MCP_SCOPES;
}

function resourceMetadataUrl(url: URL): string {
	return `${url.origin}/.well-known/oauth-protected-resource/mcp${wantsManagementAccess(url) ? "?access=manage" : ""}`;
}

function resourceMetadata(request: Request, env: PhaseoEnv): Response {
	const url = new URL(request.url);
	const origin = url.origin;
	return Response.json({
		resource: `${origin}/mcp`,
		authorization_servers: [`${removeTrailingSlashes(env.PHASEO_API_BASE_URL)}/oauth`],
		// Always listed, like gateway:access: Connections are switched on per person by the gateway
		// (the Statsig gate mcp_connections), which this public, cached document can't know. Holding
		// connections:use grants nothing while the gate is off, and the sign-in challenge never asks for it.
		scopes_supported: [...challengeScopes(url), "gateway:access", "connections:use"],
		bearer_methods_supported: ["header"],
	}, { headers: { "Cache-Control": "public, max-age=300" } });
}

function unauthorised(request: Request): Response {
	const url = new URL(request.url);
	// The plain URL requests only read-only scopes. The manage URL also requests
	// account-management scopes; the user consents to each one at sign-in.
	const scopes = challengeScopes(url);
	return new Response("Phaseo login is required.", {
		status: 401,
		headers: {
			"WWW-Authenticate": `Bearer resource_metadata="${resourceMetadataUrl(url)}", scope="${scopes.join(" ")}"`,
			"Cache-Control": "no-store",
			"X-Content-Type-Options": "nosniff",
		},
	});
}

function insufficientManagementScope(request: Request): Response {
	const url = new URL(request.url);
	return new Response("This connection does not include Phaseo account management. Sign in again and allow the permissions you want, or use the read-only URL.", {
		status: 403,
		headers: {
			"WWW-Authenticate": `Bearer error="insufficient_scope", resource_metadata="${resourceMetadataUrl(url)}", scope="${challengeScopes(url).join(" ")}"`,
			"Cache-Control": "no-store",
			"X-Content-Type-Options": "nosniff",
		},
	});
}

function secureResponse(response: Response): Response {
	const headers = new Headers(response.headers);
	headers.set("X-Content-Type-Options", "nosniff");
	headers.set("Referrer-Policy", "no-referrer");
	for (const [name, value] of Object.entries(MCP_CORS_HEADERS)) headers.set(name, value);
	return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
}

function secureMcpResponse(response: Response): Response {
	const secured = secureResponse(response);
	const headers = new Headers(secured.headers);
	headers.set("Cache-Control", "no-store");
	return new Response(secured.body, {
		status: secured.status,
		statusText: secured.statusText,
		headers,
	});
}

function openAiAppsChallenge(env: PhaseoEnv): Response {
	const token = env.OPENAI_APPS_CHALLENGE_TOKEN?.trim() ?? "";
	if (!token) return new Response("Not found", { status: 404 });
	if (token.length > 2_048) return new Response("Challenge token is invalid.", { status: 503 });
	return new Response(token, {
		status: 200,
		headers: {
			"Content-Type": "text/plain; charset=utf-8",
			"Cache-Control": "no-store",
			"X-Content-Type-Options": "nosniff",
		},
	});
}

// Google Connected Apps domain verification: the JSON file downloaded from Google Connected Console, served at
// /.well-known/google-connected-apps on the MCP host with a 200 and no redirect.
function googleConnectedAppsVerification(env: PhaseoEnv): Response {
	const file = env.GOOGLE_CONNECTED_APPS_VERIFICATION?.trim() ?? "";
	if (!file) return new Response("Not found", { status: 404 });
	let valid = file.length <= 16_384;
	if (valid) {
		try {
			const parsed: unknown = JSON.parse(file);
			valid = typeof parsed === "object" && parsed !== null && !Array.isArray(parsed);
		} catch {
			valid = false;
		}
	}
	if (!valid) return new Response("Verification file is invalid.", { status: 503 });
	return new Response(file, {
		status: 200,
		headers: {
			"Content-Type": "application/json; charset=utf-8",
			"Cache-Control": "no-store",
			"X-Content-Type-Options": "nosniff",
		},
	});
}

const DOMAIN_VERIFICATION_ROUTES: Record<string, (env: PhaseoEnv) => Response> = {
	"/.well-known/openai-apps-challenge": openAiAppsChallenge,
	"/.well-known/google-connected-apps": googleConnectedAppsVerification,
};

function isAllowedMcpOrigin(request: Request): boolean {
	const value = request.headers.get("origin");
	if (!value) return true;
	if (value === "null" || value.length > 2048) return false;
	try {
		const origin = new URL(value);
		if (origin.username || origin.password || origin.pathname !== "/" || origin.search || origin.hash) return false;
		if (origin.protocol === "https:") return true;
		return origin.protocol === "http:"
			&& (origin.hostname === "localhost" || origin.hostname === "127.0.0.1" || origin.hostname === "::1" || origin.hostname === "[::1]");
	} catch {
		return false;
	}
}

export default {
	async fetch(request: Request, env: PhaseoEnv, ctx: ExecutionContext): Promise<Response> {
		const url = new URL(request.url);
		if (url.pathname === "/mcp" && !isAllowedMcpOrigin(request)) {
			return secureResponse(new Response("Origin is not allowed.", { status: 403 }));
		}
		if (request.method === "OPTIONS") return secureResponse(new Response(null, { status: 204 }));
		const domainVerification = DOMAIN_VERIFICATION_ROUTES[url.pathname];
		if (domainVerification) {
			if (request.method !== "GET" && request.method !== "HEAD") {
				return secureResponse(new Response("Method not allowed", {
					status: 405,
					headers: { Allow: "GET, HEAD" },
				}));
			}
			const challenge = secureResponse(domainVerification(env));
			return request.method === "HEAD"
				? new Response(null, { status: challenge.status, headers: challenge.headers })
				: challenge;
		}
		if (url.pathname === "/health") return secureResponse(Response.json({ status: "ok", service: "phaseo-mcp" }));
		if (
			url.pathname === "/.well-known/oauth-protected-resource/mcp" ||
			url.pathname === "/.well-known/oauth-protected-resource"
		) return secureResponse(resourceMetadata(request, env));
		if (url.pathname !== "/mcp") return secureResponse(new Response("Not found", { status: 404 }));
		if (url.searchParams.has("access_token")) return secureResponse(new Response("Bearer tokens must use the Authorization header.", { status: 400 }));
		const boundedRequest = await boundedMcpRequest(request);
		if (boundedRequest instanceof Response) return secureResponse(boundedRequest);
		const authenticatedUser = await authenticatePhaseoUser(boundedRequest, env);
		if (!authenticatedUser) return secureResponse(unauthorised(request));
		// An existing read-only connection opened with the manage URL is asked to
		// sign in again so the user can consent to account management.
		const managementAccess = wantsManagementAccess(url);
		if (managementAccess && !hasManagementConsent(authenticatedUser)) {
			return secureResponse(insufficientManagementScope(request));
		}
		const hubListing = hubAvailable(authenticatedUser) && await listsOrCallsTools(boundedRequest)
			? await fetchHubListing(env, authenticatedUser)
			: null;
		const response = await createMcpHandler(() => createServer(env, authenticatedUser, { managementAccess, hubListing }), {
			route: "/mcp",
			legacy: "stateless",
			allowedHostnames: ["mcp.phaseo.app"],
			// Origin syntax and scheme are validated above; the handler must remain
			// interoperable with browser-based MCP hosts on arbitrary HTTPS domains.
			allowedOriginHostnames: "*",
			corsOptions: false,
			authContext: { props: { workspaceId: authenticatedUser.workspaceId } },
		})(boundedRequest, env, ctx);
		return secureMcpResponse(response);
	},
} satisfies ExportedHandler<PhaseoEnv>;
