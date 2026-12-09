// Builds the Responses API request body for one Chat completion from the thread, its settings and the composer payload.
import type { ChatSendPayload } from "@/components/(chat)/ChatConversation";
import { replayInputPrefix } from "@/components/(chat)/chatLogImport";
import { resolveChatReasoningSummary } from "@/components/(chat)/chatPayload";
import { getOpenUIContext, OPENUI_FORMAT } from "@/components/(chat)/openui/openuiHelpers";
import type { prepareAttachments } from "@/components/(chat)/playground/attachment-utils";
import {
	DEFAULT_SERVER_TOOLS,
	DEFAULT_SETTINGS,
	buildPersonalizationPrompt,
	buildServerToolDefinitions,
	getEffectiveModelSettings,
	getRequestedChatServiceTier,
	normalizeBaseUrl,
	resolveChatApiBaseUrl,
	shouldRequestImageModalities,
	type ChatApiTarget,
	type PersonalizationSettings,
} from "@/components/(chat)/playground/chat-playground-core";
import {
	getModelReasoningEffortSupport,
	resolveChatReasoningEffort,
} from "@/components/(chat)/playground/reasoningEffortSupport";
import {
	assertChatServiceTierSupported,
	getModelServiceTierSupport,
	resolveChatServiceTier,
} from "@/components/(chat)/playground/serviceTierSupport";
import type { GatewaySupportedModel } from "@/lib/fetchers/gateway/getGatewaySupportedModelIds";
import {
	getChatThreadSessionId,
	type ChatMessage,
	type ChatThread,
	type UnifiedChatEndpoint,
} from "@/lib/indexeddb/chats";
import type { ChatModelCatalog } from "./chatPlaygroundTypes";
import {
	collectRequestServerToolInputs,
	getDefaultDatetimeTimezones,
} from "./chatServerToolResults";

type BuildChatCompletionRequestOptions = {
	thread: ChatThread;
	contextMessages: ChatMessage[];
	sendPayload: ChatSendPayload | undefined;
	preparedAttachments: Awaited<ReturnType<typeof prepareAttachments>>;
	compareGroupId: string | undefined;
	requestModelId: string | undefined;
	personalization: PersonalizationSettings;
	apiTarget: ChatApiTarget;
	baseUrl: string;
	models: GatewaySupportedModel[];
	isUnified: boolean;
	isProviderSupportedForModel: ChatModelCatalog["isProviderSupportedForModel"];
	resolveRequestModelIdForProvider: ChatModelCatalog["resolveRequestModelIdForProvider"];
	/** The conversation's connections as `phaseo:mcp` tools (lib/chat/mcpConnections). */
	mcpTools?: Array<Record<string, unknown>>;
};

export function buildChatCompletionRequest({
	thread,
	contextMessages,
	sendPayload,
	preparedAttachments,
	compareGroupId,
	requestModelId,
	personalization,
	apiTarget,
	baseUrl,
	models,
	isUnified,
	isProviderSupportedForModel,
	resolveRequestModelIdForProvider,
	mcpTools = [],
}: BuildChatCompletionRequestOptions) {
	const payloadMessages = [] as Array<{
		role: string;
		content: string;
	}>;
	const selectedModelId = requestModelId ?? thread.modelId;
	const compareMeta = (compareGroupId || thread.settings.interactiveAnswers) ? {
		...(compareGroupId ? { compare_group_id: compareGroupId } : {}),
		...(thread.settings.interactiveAnswers ? { response_format: OPENUI_FORMAT } : {}),
	} : null;
	const personalizationPrompt =
		buildPersonalizationPrompt(personalization);
	const systemPrompt = thread.settings.systemPrompt?.trim() ?? "";
	const mergedSystemPrompt = [systemPrompt, personalizationPrompt]
		.filter(Boolean)
		.join("\n\n");
	if (mergedSystemPrompt) {
		payloadMessages.push({
			role: "system",
			content: mergedSystemPrompt,
		});
	}
	// Unedited messages opened from a request log go as their original
	// structured input, so tool calls, results and attachments survive.
	const replayPrefix = replayInputPrefix(thread.replay, contextMessages);
	const systemMessageCount = payloadMessages.length;
	payloadMessages.push(
		...contextMessages.slice(replayPrefix.count).map((msg) => ({
			role: msg.role,
			content: getOpenUIContext(msg),
		})),
	);

	const resolvedBaseUrl = resolveChatApiBaseUrl(apiTarget, baseUrl);
	const base = resolvedBaseUrl
		? normalizeBaseUrl(resolvedBaseUrl)
		: undefined;
	const endpoint: UnifiedChatEndpoint = "responses";
	const effectiveModelSettings = getEffectiveModelSettings(
		thread,
		selectedModelId,
	);
	const effectiveProviderId = isProviderSupportedForModel(
		selectedModelId,
		effectiveModelSettings.providerId,
	)
		? effectiveModelSettings.providerId
		: "auto";
	const requestExecutionModelId = resolveRequestModelIdForProvider(
		selectedModelId,
		effectiveProviderId,
	);
	const reasoningEffortSupport = getModelReasoningEffortSupport({
		models,
		modelId: selectedModelId,
		providerId: effectiveProviderId,
		requestModelId:
			effectiveProviderId === "auto" ? null : requestExecutionModelId,
	});
	const resolvedReasoningEffort = resolveChatReasoningEffort(
		effectiveModelSettings.reasoningEffort ?? "medium",
		reasoningEffortSupport,
	);
	const serviceTierSupport = getModelServiceTierSupport({
		models,
		modelId: selectedModelId,
		providerId: effectiveProviderId,
		requestModelId:
			effectiveProviderId === "auto" ? null : requestExecutionModelId,
	});
	const resolvedServiceTier = resolveChatServiceTier(
		effectiveModelSettings.serviceTier ?? "standard",
	);
	assertChatServiceTierSupported(resolvedServiceTier, serviceTierSupport);
	const wantsImageModalities =
		endpoint === "responses" &&
		(effectiveModelSettings.imageOutputEnabled ||
			shouldRequestImageModalities(selectedModelId));
	const streamEnabled =
		endpoint === "responses" &&
		Boolean(effectiveModelSettings.stream) &&
		!wantsImageModalities;
	const textInput = payloadMessages
		.filter((message) => message.content.trim().length > 0)
		.map((message, index) => {
			const isLatestUserTurn =
				message.role === "user" &&
				index === payloadMessages.length - 1;
			if (
				!isLatestUserTurn ||
				endpoint !== "responses" ||
				!preparedAttachments.length
			) {
				return {
					role: message.role,
					content: message.content,
				};
			}
			const contentParts: Array<Record<string, unknown>> = [];
			const latestMessageText = sendPayload?.content?.trim() ?? "";
			if (latestMessageText) {
				contentParts.push({
					type: "input_text",
					text: latestMessageText,
				});
			}
			for (const attachment of preparedAttachments) {
				if (attachment.isImage) {
					contentParts.push({
						type: "input_image",
						image_url: attachment.dataUrl,
					});
				} else if (attachment.isAudio) {
					const data = attachment.dataUrl.includes(",")
						? attachment.dataUrl.split(",")[1] ?? ""
						: attachment.dataUrl;
					const formatFromMime = attachment.mimeType
						.toLowerCase()
						.split("/")
						[1]?.split(";")[0]
						?.trim();
					contentParts.push({
						type: "input_audio",
						input_audio: {
							data,
							format: formatFromMime || "wav",
						},
					});
				} else if (attachment.isVideo) {
					contentParts.push({
						type: "input_video",
						url: attachment.dataUrl,
					});
				} else {
					contentParts.push({
						type: "input_file",
						filename: attachment.name,
						file_data: attachment.dataUrl,
					});
				}
			}
			return {
				role: message.role,
				content: contentParts,
			};
		});
	// Replay items are Responses input items of other shapes; code below only
	// looks for the system message by role, which they never claim.
	const input: typeof textInput = replayPrefix.items.length > 0
		? [
				...textInput.slice(0, systemMessageCount),
				...(replayPrefix.items as typeof textInput),
				...textInput.slice(systemMessageCount),
			]
		: textInput;
	const requestBody: Record<string, unknown> = {
		model: requestExecutionModelId,
		session_id: getChatThreadSessionId(thread),
	};
	let requestUsesGatewayDatetimeServerTool = false;
	let requestServerToolInputs = new Map<
		string,
		Record<string, unknown>
	>();
	const setOptionalRequestNumber = (
		key: string,
		value: number | null | undefined,
	) => {
		if (typeof value === "number" && Number.isFinite(value)) {
			requestBody[key] = value;
		}
	};
	setOptionalRequestNumber("temperature", effectiveModelSettings.temperature);
	setOptionalRequestNumber(
		"max_output_tokens",
		effectiveModelSettings.maxOutputTokens,
	);
	setOptionalRequestNumber("top_p", effectiveModelSettings.topP);
	setOptionalRequestNumber("top_k", effectiveModelSettings.topK);
	setOptionalRequestNumber("min_p", effectiveModelSettings.minP);
	setOptionalRequestNumber("top_a", effectiveModelSettings.topA);
	setOptionalRequestNumber(
		"presence_penalty",
		effectiveModelSettings.presencePenalty,
	);
	setOptionalRequestNumber(
		"frequency_penalty",
		effectiveModelSettings.frequencyPenalty,
	);
	setOptionalRequestNumber(
		"repetition_penalty",
		effectiveModelSettings.repetitionPenalty,
	);
	setOptionalRequestNumber("seed", effectiveModelSettings.seed);
	const requestedServiceTier = getRequestedChatServiceTier({
		serviceTier: resolvedServiceTier,
	});
	requestBody.service_tier = requestedServiceTier;
	if (endpoint === "responses") {
		requestBody.input = input;
		requestBody.meta = true;
		requestBody.stream = streamEnabled;
		if (wantsImageModalities) {
			requestBody.modalities = ["text", "image"];
		}
		const apiServerToolsEnabled =
			sendPayload?.apiServerToolsEnabled ??
			effectiveModelSettings.apiServerToolsEnabled ??
			DEFAULT_SETTINGS.apiServerToolsEnabled;
		const datetimeTimezones = getDefaultDatetimeTimezones();
		const serverTools = isUnified && apiServerToolsEnabled
			? buildServerToolDefinitions(
					sendPayload?.serverTools ??
						effectiveModelSettings.serverTools ??
						DEFAULT_SERVER_TOOLS,
					sendPayload?.serverToolConfigs ??
						effectiveModelSettings.serverToolConfigs,
					{ datetimeTimezones },
				)
			: [];
		// Connections are the person's own choice for this chat, so they go out with or without the other server tools.
		const tools = isUnified && mcpTools.length > 0 ? [...serverTools, ...mcpTools] : serverTools;
		if (tools.length > 0) {
			requestBody.tools = tools;
			requestServerToolInputs =
				collectRequestServerToolInputs(tools);
			requestUsesGatewayDatetimeServerTool = tools.some(
				(tool) => tool.type === "gateway:datetime",
			);
		}
		// Chat can't run a logged request's own functions. Declaring them keeps
		// the imported tool calls valid. Without server tools, tool_choice
		// "none" also stops new calls; with them, a stray call only shows as a
		// tool call because later turns are sent as text.
		const replayFunctionTools = thread.replay?.functionTools ?? [];
		if (replayFunctionTools.length > 0) {
			requestBody.tools = [...tools, ...replayFunctionTools];
			if (tools.length === 0) requestBody.tool_choice = "none";
		}
	}

	if (effectiveProviderId && effectiveProviderId !== "auto") {
		requestBody.provider = {
			only: [effectiveProviderId],
		};
	}
	if (endpoint === "responses" && effectiveModelSettings.reasoningEnabled) {
		requestBody.reasoning = {
			effort: resolvedReasoningEffort,
			summary: resolveChatReasoningSummary(selectedModelId),
		};
	}
	return {
		selectedModelId,
		compareMeta,
		base,
		endpoint,
		effectiveProviderId,
		streamEnabled,
		input,
		requestBody,
		requestUsesGatewayDatetimeServerTool,
		requestServerToolInputs,
		requestedServiceTier,
	};
}
