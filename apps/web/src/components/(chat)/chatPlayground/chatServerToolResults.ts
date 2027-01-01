// Server tool helpers for Chat: fill tool calls from the request's tool inputs and answer datetime calls in the browser.
import type { ChatToolCall } from "@/components/(chat)/chatPayload";
import { APP_HEADERS } from "@/components/(chat)/playground/chat-playground-core";
import { parseChatErrorResponse } from "@/components/(chat)/playground/chat-request-errors";
import { fetchChatWebApi } from "@/lib/web-api/client";

export const DATETIME_TOOL_NAMES = new Set(["gateway_datetime", "gateway:datetime"]);

export const isPlainRecord = (value: unknown): value is Record<string, unknown> =>
	Boolean(value) && typeof value === "object" && !Array.isArray(value);

const normalizeServerToolKey = (value: unknown) => {
	if (typeof value !== "string") return null;
	const normalized = value.trim();
	if (!normalized) return null;
	if (DATETIME_TOOL_NAMES.has(normalized)) return "gateway:datetime";
	return normalized;
};

const hasRenderableToolValue = (value: unknown): boolean => {
	if (value == null) return false;
	if (typeof value === "string") return value.trim().length > 0;
	if (Array.isArray(value)) {
		return value.some((item) => hasRenderableToolValue(item));
	}
	if (isPlainRecord(value)) {
		return Object.values(value).some((item) =>
			hasRenderableToolValue(item),
		);
	}
	return true;
};

export const collectRequestServerToolInputs = (tools: unknown[]) => {
	const inputs = new Map<string, Record<string, unknown>>();
	for (const tool of tools) {
		if (!isPlainRecord(tool)) continue;
		const key = normalizeServerToolKey(tool.type);
		if (!key || !isPlainRecord(tool.parameters)) continue;
		inputs.set(key, tool.parameters);
	}
	return inputs;
};

const getBrowserTimeZone = () => {
	try {
		return Intl.DateTimeFormat().resolvedOptions().timeZone || null;
	} catch {
		return null;
	}
};

const appendTimezone = (timezones: string[], value: unknown) => {
	if (typeof value !== "string") return;
	const timezone = value.trim();
	if (timezone && !timezones.includes(timezone)) {
		timezones.push(timezone);
	}
};

const appendTimezoneList = (timezones: string[], value: unknown) => {
	if (!Array.isArray(value)) return;
	for (const item of value) {
		appendTimezone(timezones, item);
	}
};

export const getDefaultDatetimeTimezones = () => {
	const timezones: string[] = [];
	appendTimezone(timezones, "UTC");
	appendTimezone(timezones, getBrowserTimeZone());
	return timezones.length ? timezones : ["UTC"];
};

const parseToolInput = (toolCall: ChatToolCall): Record<string, unknown> => {
	if (isPlainRecord(toolCall.input)) {
		return toolCall.input as Record<string, unknown>;
	}
	if (toolCall.inputText) {
		try {
			const parsed = JSON.parse(toolCall.inputText);
			if (isPlainRecord(parsed)) {
				return parsed as Record<string, unknown>;
			}
		} catch {
			return {};
		}
	}
	return {};
};

const mergeRequestToolInput = (
	toolInput: Record<string, unknown>,
	requestInput: Record<string, unknown>,
) => {
	const merged = {
		...requestInput,
		...toolInput,
	};
	for (const [key, value] of Object.entries(requestInput)) {
		if (
			hasRenderableToolValue(value) &&
			!hasRenderableToolValue(toolInput[key])
		) {
			merged[key] = value;
		}
	}
	return merged;
};

export const enrichToolCallWithRequestInput = (
	toolCall: ChatToolCall,
	requestServerToolInputs: Map<string, Record<string, unknown>>,
): ChatToolCall => {
	const key =
		normalizeServerToolKey(toolCall.name) ??
		normalizeServerToolKey(toolCall.type);
	if (!key) return toolCall;
	const requestInput = requestServerToolInputs.get(key);
	if (!requestInput || !hasRenderableToolValue(requestInput)) {
		return toolCall;
	}
	if (key === "gateway:datetime") {
		return {
			...toolCall,
			input: requestInput,
			inputText: JSON.stringify(requestInput),
		};
	}
	const toolInput = parseToolInput(toolCall);
	const mergedInput = mergeRequestToolInput(toolInput, requestInput);
	if (
		JSON.stringify(mergedInput) === JSON.stringify(toolInput) &&
		hasRenderableToolValue(toolInput)
	) {
		return toolCall;
	}
	return {
		...toolCall,
		input: mergedInput,
		inputText: JSON.stringify(mergedInput),
	};
};

const isValidTimezone = (timezone: string) => {
	try {
		new Intl.DateTimeFormat("en-US", { timeZone: timezone }).format(new Date());
		return true;
	} catch {
		return false;
	}
};

const extractShortOffset = (offsetName: string) => {
	if (offsetName === "UTC" || offsetName === "GMT") {
		return "+00:00";
	}
	const match = offsetName.match(/^GMT([+-])(\d{1,2})(?::?(\d{2}))?$/i);
	if (!match) {
		return "+00:00";
	}
	const sign = match[1];
	const hours = String(Number(match[2])).padStart(2, "0");
	const minutes = String(Number(match[3] ?? "0")).padStart(2, "0");
	return `${sign}${hours}:${minutes}`;
};

const formatIsoInTimezone = (date: Date, timezone: string) => {
	const parts = new Intl.DateTimeFormat("en-CA", {
		timeZone: timezone,
		year: "numeric",
		month: "2-digit",
		day: "2-digit",
		hour: "2-digit",
		minute: "2-digit",
		second: "2-digit",
		hourCycle: "h23",
		timeZoneName: "shortOffset",
	}).formatToParts(date);
	const partMap = new Map(parts.map((part) => [part.type, part.value]));
	const offsetName = partMap.get("timeZoneName") ?? "GMT";
	const offset = extractShortOffset(offsetName);
	return `${partMap.get("year") ?? "0000"}-${partMap.get("month") ?? "01"}-${partMap.get("day") ?? "01"}T${partMap.get("hour") ?? "00"}:${partMap.get("minute") ?? "00"}:${partMap.get("second") ?? "00"}.${String(date.getUTCMilliseconds()).padStart(3, "0")}${offset}`;
};

export const buildClientDatetimeToolResults = (
	toolCalls: ChatToolCall[],
	defaultTimezones: string[],
) => {
	const results: Array<{ toolCallId: string; content: string }> = [];
	for (const toolCall of toolCalls) {
		if (!DATETIME_TOOL_NAMES.has(toolCall.name)) return null;
		const input = parseToolInput(toolCall);
		const timezones: string[] = [];
		appendTimezoneList(timezones, input.timezones);
		const resolvedTimezones = timezones.length
			? timezones
			: defaultTimezones.length
				? defaultTimezones
				: ["UTC"];
		const invalidTimezone = resolvedTimezones.find(
			(timezone) => !isValidTimezone(timezone),
		);
		if (invalidTimezone) {
			results.push({
				toolCallId: toolCall.id,
				content: JSON.stringify({
					error: "invalid_timezone",
					timezone: invalidTimezone,
					timezones: resolvedTimezones,
					message: "timezones must contain valid IANA timezone names",
				}),
			});
			continue;
		}
		const now = new Date();
		const datetimeResults = resolvedTimezones.map((timezone) => ({
			timezone,
			datetime: formatIsoInTimezone(now, timezone),
		}));
		results.push({
			toolCallId: toolCall.id,
			content: JSON.stringify({
				timezones: datetimeResults,
			}),
		});
	}
	return results.length ? results : null;
};

type ChatDatetimeToolResult = { toolCallId: string; content: string };

/** Sends the browser's datetime answers back to the model and returns its reply payload. */
export async function fetchChatDatetimeContinuation({
	input,
	pendingClientDatetimeToolCalls,
	toolResults,
	requestBody,
	base,
	shouldDebug,
}: {
	input: unknown[];
	pendingClientDatetimeToolCalls: ChatToolCall[];
	toolResults: ChatDatetimeToolResult[];
	requestBody: Record<string, unknown>;
	base: string | undefined;
	shouldDebug: boolean;
}) {
	const continuationInput = [
		...input,
		...pendingClientDatetimeToolCalls.map((toolCall) => ({
			type: "function_call",
			call_id: toolCall.id,
			name: toolCall.name,
			arguments:
				toolCall.inputText ??
				JSON.stringify(toolCall.input ?? {}),
		})),
		...toolResults.map((result) => ({
			type: "function_call_output",
			call_id: result.toolCallId,
			output: result.content,
		})),
	];
	const continuationBody = {
		...requestBody,
		input: continuationInput,
		stream: false,
		tools: undefined,
		tool_choice: undefined,
	};
	const continuationResponse = await fetchChatWebApi(
		"/api/chat/text",
		{
			method: "POST",
			headers: {
				"Content-Type": "application/json",
			},
			body: JSON.stringify({
				baseUrl: base,
				requestBody: continuationBody,
				appHeaders: APP_HEADERS,
				debug: shouldDebug,
			}),
		},
	);
	if (continuationResponse.ok) {
		const contentType =
			continuationResponse.headers.get(
				"content-type",
			) ?? "";
		const continuationData = contentType.includes(
			"application/json",
		)
			? await continuationResponse.json()
			: {
					output_text:
						await continuationResponse.text(),
				};
		return continuationData;
	}
	throw await parseChatErrorResponse(continuationResponse);
}
