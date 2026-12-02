// src/components/gateway/Quickstart.tsx
import { Link } from "@/i18n/navigation";
import {
	Check,
	Copy,
	KeyRound,
	Settings2,
	Shield,
	TerminalSquare,
} from "lucide-react";
import { Alert, AlertTitle, AlertDescription } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { ANTHROPIC_SDK_BASE_URL, BASE_URL } from "./config";
import { safeDecodeURIComponent } from "@/lib/utils/safe-decode";
import { capabilityToEndpoints } from "@/lib/config/capabilityToEndpoints";
import { resolveGatewayPath } from "./endpoint-paths";
import { EndpointRoutesTable } from "./EndpointRoutesTable";
import { QuickstartUsageSection } from "./QuickstartUsageSection";
import { AgentPromptPanel } from "./AgentPromptPanel";
import { buildJavaSdkQuickstart } from "./javaSdkQuickstart";
import { buildEndpointRoutes, getSupportedEndpointOptions } from "./endpointRoutes";
import {
	AI_SDK_ENDPOINTS,
	GENERIC_PHASEO_SDK_ENDPOINTS,
	PHASEO_METHODS,
	LANGUAGE_OPTIONS,
	OPENAI_METHODS,
	STREAMING_PATHS,
	type LanguageOption,
} from "./quickstartSdkConfig";
import {
	applyRoutingPreferenceToPayload,
	buildExamplePayload,
	jsonToPythonLiteral,
	resolveRoutingPreference,
} from "./quickstartPayloads";
import { useEffect, useMemo, useState } from "react";
import { useLocale, useTranslations } from "@/i18n/react";
import type { QuickstartRequestContext } from "./requestContext";
import { captureProductEvent } from "@/lib/productAnalytics";
import { getLocalizedDocsHref } from "@/lib/docs";
import { useDisplayPreferences } from "@/components/providers/DisplayPreferencesProvider";
import type { ByokOnlyProvider } from "./byokOnly";
import { writeClipboardText } from "@/lib/clipboard";

interface QuickstartProps {
	mode?: "generation" | "model-metadata";
	modelId?: string;
	aliases?: string[];
	apiModelIds?: string[];
	primaryModelIdentifier?: string;
	acceptedModelIdentifiers?: string[];
	primaryModelIdentifierByEndpoint?: Record<string, string>;
	acceptedModelIdentifiersByEndpoint?: Record<string, string[]>;
	supportedParametersByEndpoint?: Record<
		string,
		Array<{
			param_id: string;
			provider_count_supported: number;
			provider_count_total: number;
			support_level: "all_providers" | "some_providers";
			providers: Array<{
				api_provider_id: string;
				api_provider_name: string;
				supported: boolean;
			}>;
		}>
	>;
	endpoint?: string | null;
	supportedEndpoints?: string[];
	showHeader?: boolean;
	requestContext?: QuickstartRequestContext;
	byokOnlyProviders?: ByokOnlyProvider[];
}

const normalizeEndpointValue = (value: string | null | undefined) =>
	value ? value.toLowerCase().replace(/^\//, "").replace(/\//g, ".") : "";

type LanguageFamilyId =
	| "curl"
	| "typescript"
	| "python"
	| "go"
	| "csharp"
	| "java"
	| "php"
	| "ruby";

type ServiceTier = "standard" | "priority" | "flex";

const LANGUAGE_FAMILY_ORDER: LanguageFamilyId[] = [
	"typescript",
	"python",
	"curl",
	"go",
	"csharp",
	"java",
	"php",
	"ruby",
];

const LANGUAGE_DEFAULT_ORDER = [
	"typescript-sdk",
	"ai-sdk",
	"node-fetch",
	"python-sdk",
	"python-requests",
	"openai-node",
	"openai-python",
	"curl",
	"go-sdk",
	"csharp-sdk",
	"java-sdk",
	"php-sdk",
	"ruby-sdk",
	"agent-sdk-ts",
	"agent-sdk-python",
	"agent-sdk-go",
	"agent-sdk-csharp",
	"agent-sdk-php",
	"agent-sdk-ruby",
	"anthropic-node",
	"anthropic-python",
] as const;

const LANGUAGE_FAMILY_META: Record<
	LanguageFamilyId,
	{ label: string; values: string[] }
> = {
	curl: { label: "cURL", values: ["curl"] },
	typescript: {
		label: "TypeScript",
		values: [
			"typescript-sdk",
			"agent-sdk-ts",
			"ai-sdk",
			"openai-node",
			"anthropic-node",
			"node-fetch",
		],
	},
	python: {
		label: "Python",
		values: [
			"python-sdk",
			"agent-sdk-python",
			"openai-python",
			"anthropic-python",
			"python-requests",
		],
	},
	go: { label: "Go", values: ["go-sdk", "agent-sdk-go"] },
	csharp: { label: "C#", values: ["csharp-sdk", "agent-sdk-csharp"] },
	java: { label: "Java", values: ["java-sdk"] },
	php: { label: "PHP", values: ["php-sdk", "agent-sdk-php"] },
	ruby: { label: "Ruby", values: ["ruby-sdk", "agent-sdk-ruby"] },
};

const LANGUAGE_VARIANT_LABELS: Partial<Record<string, string>> = {
	curl: "HTTP",
	"ai-sdk": "Vercel AI SDK",
	"node-fetch": "Fetch",
	"python-requests": "Requests",
	"typescript-sdk": "SDK",
	"python-sdk": "SDK",
	"go-sdk": "SDK",
	"csharp-sdk": "SDK",
	"java-sdk": "SDK",
	"php-sdk": "SDK",
	"ruby-sdk": "SDK",
	"agent-sdk-ts": "Agent SDK",
	"agent-sdk-python": "Agent SDK",
	"agent-sdk-go": "Agent SDK",
	"agent-sdk-csharp": "Agent SDK",
	"agent-sdk-php": "Agent SDK",
	"agent-sdk-ruby": "Agent SDK",
	"openai-node": "OpenAI",
	"openai-python": "OpenAI",
	"anthropic-node": "Anthropic",
	"anthropic-python": "Anthropic",
};

const STREAMING_SNIPPET_LANGUAGES = new Set([
	"curl",
	"node-fetch",
	"python-requests",
	"ai-sdk",
	"typescript-sdk",
	"python-sdk",
	"go-sdk",
	"csharp-sdk",
	"java-sdk",
	"php-sdk",
	"ruby-sdk",
]);
const DOCS_BASE_URL = "https://phaseo.app/docs/v1";
const SERVICE_TIERS_DOCS_HREF = `${DOCS_BASE_URL}/guides/service-tiers`;
const STREAMING_DOCS_HREF = `${DOCS_BASE_URL}/guides/streaming`;
const ENDPOINT_DOCS_BY_VALUE: Partial<Record<string, { label: string; href: string }>> = {
	extractions: {
		label: "Extractions API",
		href: `${DOCS_BASE_URL}/api-reference/endpoint/extractions`,
	},
	models: {
		label: "Model discovery",
		href: `${DOCS_BASE_URL}/sdk-reference/sdk/get-models`,
	},
	responses: {
		label: "Responses API",
		href: `${DOCS_BASE_URL}/api-reference/endpoint/responses`,
	},
	decisions: {
		label: "Decisions API",
		href: `${DOCS_BASE_URL}/api-reference/endpoint/decisions`,
	},
	"chat.completions": {
		label: "Chat Completions API",
		href: `${DOCS_BASE_URL}/api-reference/endpoint/chat-completions`,
	},
	messages: {
		label: "Anthropic Messages API",
		href: `${DOCS_BASE_URL}/api-reference/endpoint/anthropic-messages`,
	},
};
const LANGUAGE_DOCS_BY_VALUE: Partial<Record<string, { label: string; href: string }>> = {
	"typescript-sdk": {
		label: "TypeScript SDK",
		href: `${DOCS_BASE_URL}/sdk-reference/typescript/overview`,
	},
	"python-sdk": {
		label: "Python SDK",
		href: `${DOCS_BASE_URL}/sdk-reference/python/overview`,
	},
	"go-sdk": {
		label: "Go SDK",
		href: `${DOCS_BASE_URL}/sdk-reference/client/overview`,
	},
	"csharp-sdk": {
		label: "C# SDK",
		href: `${DOCS_BASE_URL}/sdk-reference/client/overview`,
	},
	"java-sdk": {
		label: "Java SDK",
		href: `${DOCS_BASE_URL}/sdk-reference/client/overview`,
	},
	"php-sdk": {
		label: "PHP SDK",
		href: `${DOCS_BASE_URL}/sdk-reference/client/overview`,
	},
	"ruby-sdk": {
		label: "Ruby SDK",
		href: `${DOCS_BASE_URL}/sdk-reference/client/overview`,
	},
	"ai-sdk": {
		label: "Vercel AI SDK",
		href: `${DOCS_BASE_URL}/sdk-reference/sdk/ai-sdk`,
	},
	"agent-sdk-ts": {
		label: "TypeScript Agent SDK",
		href: `${DOCS_BASE_URL}/sdk-reference/agent/overview`,
	},
	"agent-sdk-python": {
		label: "Python Agent SDK",
		href: `${DOCS_BASE_URL}/sdk-reference/agent/overview`,
	},
	"agent-sdk-go": {
		label: "Go Agent SDK",
		href: `${DOCS_BASE_URL}/sdk-reference/agent/overview`,
	},
	"agent-sdk-csharp": {
		label: "C# Agent SDK",
		href: `${DOCS_BASE_URL}/sdk-reference/agent/overview`,
	},
	"agent-sdk-php": {
		label: "PHP Agent SDK",
		href: `${DOCS_BASE_URL}/sdk-reference/agent/overview`,
	},
	"agent-sdk-ruby": {
		label: "Ruby Agent SDK",
		href: `${DOCS_BASE_URL}/sdk-reference/agent/overview`,
	},
	"openai-node": {
		label: "OpenAI-compatible API",
		href: `${DOCS_BASE_URL}/api-reference/endpoint/chat-completions`,
	},
	"openai-python": {
		label: "OpenAI-compatible API",
		href: `${DOCS_BASE_URL}/api-reference/endpoint/chat-completions`,
	},
	"anthropic-node": {
		label: "Anthropic Messages API",
		href: `${DOCS_BASE_URL}/api-reference/endpoint/anthropic-messages`,
	},
	"anthropic-python": {
		label: "Anthropic Messages API",
		href: `${DOCS_BASE_URL}/api-reference/endpoint/anthropic-messages`,
	},
};

const getLanguageFamilyId = (language: string): LanguageFamilyId | null => {
	for (const familyId of LANGUAGE_FAMILY_ORDER) {
		if (LANGUAGE_FAMILY_META[familyId].values.includes(language)) {
			return familyId;
		}
	}
	return null;
};

const JSON_INDENT = 4;

const formatEmbeddedObject = (json: string, indentSize: number) => {
	const lines = json.split("\n");
	if (lines.length <= 2) return "";
	const indent = " ".repeat(indentSize);
	const baseIndent = " ".repeat(JSON_INDENT);
	return lines
		.slice(1, -1)
		.map((line) =>
			`${indent}${line.startsWith(baseIndent) ? line.slice(baseIndent.length) : line}`,
		)
		.join("\n");
};

export default function Quickstart({
	mode = "generation",
	modelId,
	aliases,
	apiModelIds,
	primaryModelIdentifier,
	acceptedModelIdentifiers,
	primaryModelIdentifierByEndpoint,
	acceptedModelIdentifiersByEndpoint,
	supportedParametersByEndpoint,
	endpoint,
	supportedEndpoints = [],
	showHeader = true,
	requestContext,
	byokOnlyProviders = [],
}: QuickstartProps) {
	const t = useTranslations("Catalogue.models.detail.quickstart");
	const locale = useLocale();
	const { preferences } = useDisplayPreferences();
	const preferredLanguage = {
		typescript: "typescript-sdk",
		python: "python-sdk",
		curl: "curl",
	}[preferences.codeLanguage];
	const supportedEndpointOptions = useMemo(
		() => {
			const options = getSupportedEndpointOptions(supportedEndpoints, endpoint);
			return /^scaledown\/compress(?:-\d+)?$/i.test(modelId ?? "")
				? options.filter((option) => option.value !== "messages") : options;
		},
		[supportedEndpoints, endpoint, modelId],
	);
	const isModelMetadataQuickstart = mode === "model-metadata" || supportedEndpointOptions.length === 0;

	const availableEndpoints = useMemo(() => {
		if (isModelMetadataQuickstart) {
			return [{ value: "models", label: "Models" }];
		}
		return supportedEndpointOptions;
	}, [isModelMetadataQuickstart, supportedEndpointOptions]);

	const defaultEndpoint = useMemo(() => {
		if (isModelMetadataQuickstart) return "models";
		return (
			availableEndpoints.find((e) => e.value === "responses")?.value ||
			availableEndpoints.find((e) => e.value === "chat.completions")?.value ||
			availableEndpoints.find((e) => e.value === "messages")?.value ||
			availableEndpoints[0]?.value ||
			"chat.completions"
		);
	}, [availableEndpoints, isModelMetadataQuickstart]);

	const endpointRoutes = useMemo(
		() => buildEndpointRoutes(availableEndpoints),
		[availableEndpoints],
	);

	const [selectedEndpoint, setSelectedEndpoint] = useState(defaultEndpoint);
	const [selectedLanguageOverride, setSelectedLanguage] = useState<string | null>(null);
	const selectedLanguage = selectedLanguageOverride ?? preferredLanguage;
	const [selectedServiceTier, setSelectedServiceTier] =
		useState<ServiceTier>("standard");
	const batchEnabled = false;
	const [streamingEnabled, setStreamingEnabled] = useState(false);
	const [showAllEndpointRoutes, setShowAllEndpointRoutes] = useState(false);
	const [apiKeyCommandCopied, setApiKeyCommandCopied] = useState(false);

	useEffect(() => {
		if (!apiKeyCommandCopied) return;
		const timer = window.setTimeout(() => setApiKeyCommandCopied(false), 1800);
		return () => window.clearTimeout(timer);
	}, [apiKeyCommandCopied]);

	useEffect(() => {
		if (!availableEndpoints.some((e) => e.value === selectedEndpoint)) {
			setSelectedEndpoint(defaultEndpoint);
		}
	}, [availableEndpoints, defaultEndpoint, selectedEndpoint]);

	const quickstartEndpoint = batchEnabled ? "batch.create" : selectedEndpoint;

	const supportedLanguageSet = useMemo(() => {
		if (isModelMetadataQuickstart) {
			return new Set<string>([
				"curl",
				"typescript-sdk",
				"node-fetch",
				"python-sdk",
				"python-requests",
				"go-sdk",
				"csharp-sdk",
				"java-sdk",
				"php-sdk",
				"ruby-sdk",
			]);
		}
		const normalizedEndpoint = normalizeEndpointValue(quickstartEndpoint);
		if (normalizedEndpoint === "parse") {
			return new Set<string>([
				"curl",
				"node-fetch",
				"python-requests",
				"typescript-sdk",
			]);
		}
		const supported = new Set<string>([
			"curl",
			"node-fetch",
			"python-requests",
		]);
		if (GENERIC_PHASEO_SDK_ENDPOINTS.has(normalizedEndpoint)) {
			supported.add("go-sdk");
			supported.add("csharp-sdk");
			supported.add("java-sdk");
			supported.add("php-sdk");
			supported.add("ruby-sdk");
		}
		if (AI_SDK_ENDPOINTS.has(normalizedEndpoint)) {
			supported.add("ai-sdk");
			supported.add("agent-sdk-ts");
			supported.add("agent-sdk-python");
			supported.add("agent-sdk-go");
			supported.add("agent-sdk-csharp");
			supported.add("agent-sdk-php");
			supported.add("agent-sdk-ruby");
		}
		if (
			PHASEO_METHODS[normalizedEndpoint] ||
			normalizedEndpoint === "messages"
		) {
			supported.add("typescript-sdk");
			supported.add("python-sdk");
		}
		if (OPENAI_METHODS[normalizedEndpoint]) {
			supported.add("openai-python");
			supported.add("openai-node");
		}
		if (normalizedEndpoint === "messages") {
			supported.add("anthropic-python");
			supported.add("anthropic-node");
		}
		return supported;
	}, [isModelMetadataQuickstart, quickstartEndpoint]);

	const availableLanguages = useMemo(
		() =>
			LANGUAGE_OPTIONS.filter((option) =>
				supportedLanguageSet.has(option.value),
			),
		[supportedLanguageSet],
	);

	const selectedLanguageOption = useMemo(
		() =>
			availableLanguages.find((option) => option.value === selectedLanguage) ??
			LANGUAGE_OPTIONS.find((option) => option.value === selectedLanguage) ??
			null,
		[availableLanguages, selectedLanguage],
	);

	const selectedEndpointOption = useMemo(
		() =>
			availableEndpoints.find((option) => option.value === selectedEndpoint) ??
			null,
		[availableEndpoints, selectedEndpoint],
	);
	const supportedParameters =
		supportedParametersByEndpoint?.[selectedEndpoint] ?? [];

	const supportsServiceTier = useMemo(() => {
		if (isModelMetadataQuickstart) return false;
		const normalized = normalizeEndpointValue(selectedEndpoint);
		return (
			normalized === "responses" ||
			normalized === "chat.completions" ||
			normalized === "messages"
		);
	}, [isModelMetadataQuickstart, selectedEndpoint]);

	const availableLanguageFamilies = useMemo(
		() =>
			LANGUAGE_FAMILY_ORDER.map((familyId) => {
				const meta = LANGUAGE_FAMILY_META[familyId];
				const options = meta.values
					.map((value) =>
						availableLanguages.find((option) => option.value === value) ?? null,
					)
					.filter((option): option is LanguageOption => Boolean(option));
				return {
					id: familyId,
					label: meta.label,
					options,
				};
			}).filter((family) => family.options.length > 0),
		[availableLanguages],
	);

	const selectedLanguageFamily = useMemo(
		() =>
			availableLanguageFamilies.find((family) =>
				family.options.some((option) => option.value === selectedLanguage),
			) ?? availableLanguageFamilies[0] ?? null,
		[availableLanguageFamilies, selectedLanguage],
	);

	const secondaryLanguageOptions = selectedLanguageFamily?.options ?? [];

	useEffect(() => {
		if (!supportedLanguageSet.has(selectedLanguage)) {
			const selectedFamilyId = getLanguageFamilyId(selectedLanguage);
			const selectedVariantLabel =
				LANGUAGE_VARIANT_LABELS[selectedLanguage] ?? null;
			const familyFallback =
				selectedFamilyId
					? LANGUAGE_FAMILY_META[selectedFamilyId].values.find((value) =>
							supportedLanguageSet.has(value),
					  ) ?? null
					: null;
			const variantFallback = selectedVariantLabel
				? LANGUAGE_DEFAULT_ORDER.find(
						(value) =>
							supportedLanguageSet.has(value) &&
							(LANGUAGE_VARIANT_LABELS[value] ?? null) === selectedVariantLabel,
				  ) ?? null
				: null;
			const fallback =
				familyFallback ||
				variantFallback ||
				LANGUAGE_DEFAULT_ORDER.find((value) => supportedLanguageSet.has(value)) ||
				availableLanguages.find(
					(option) =>
						supportedLanguageSet.has(option.value) && !option.disabled,
				)?.value ||
				"curl";
			setSelectedLanguage(fallback);
		}
	}, [availableLanguages, selectedLanguage, supportedLanguageSet]);

	const supportsStreaming = useMemo(() => {
		if (isModelMetadataQuickstart) return false;
		if (batchEnabled) return false;
		if (!STREAMING_SNIPPET_LANGUAGES.has(selectedLanguage)) return false;
		const normalized = normalizeEndpointValue(selectedEndpoint);
		if (!normalized) return false;
		if (
			normalized === "chat.completions" ||
			normalized === "responses" ||
			normalized === "messages"
		) {
			return true;
		}
		const mapped = capabilityToEndpoints[normalized] ?? [];
		return mapped.some((value) => STREAMING_PATHS.has(value));
	}, [batchEnabled, isModelMetadataQuickstart, selectedEndpoint, selectedLanguage]);

	useEffect(() => {
		if (!supportsStreaming && streamingEnabled) {
			// react-doctor-disable-next-line
			setStreamingEnabled(false);
		}
	}, [supportsStreaming, streamingEnabled]);

	const normalizedSelectedEndpoint = normalizeEndpointValue(selectedEndpoint);

	const endpointPrimaryModelIdentifier =
		primaryModelIdentifierByEndpoint?.[normalizedSelectedEndpoint] ??
		primaryModelIdentifier;

	const endpointAcceptedIdentifiers =
		acceptedModelIdentifiersByEndpoint?.[normalizedSelectedEndpoint] ??
		acceptedModelIdentifiers ??
		[];

	const decodedAcceptedIdentifiers = useMemo(
		() =>
			Array.from(
				new Set([
					...(endpointAcceptedIdentifiers.map((identifier) =>
						safeDecodeURIComponent(identifier),
					) ?? []),
					...(endpointAcceptedIdentifiers.length === 0
						? [
								...(apiModelIds?.map((identifier) =>
									safeDecodeURIComponent(identifier),
								) ?? []),
								...(aliases?.map((alias) =>
									safeDecodeURIComponent(alias),
								) ?? []),
						  ]
						: []),
				]),
			).filter(Boolean),
		[aliases, apiModelIds, endpointAcceptedIdentifiers],
	);

	const decodedAliases = useMemo(
		() =>
			new Set(
				(aliases?.map((alias) => safeDecodeURIComponent(alias)) ?? []).filter(
					Boolean,
				),
			),
		[aliases],
	);
	const canonicalAcceptedIdentifiers = useMemo(
		() =>
			decodedAcceptedIdentifiers.filter(
				(identifier) => !decodedAliases.has(identifier),
			),
		[decodedAcceptedIdentifiers, decodedAliases],
	);

	const model =
		safeDecodeURIComponent(endpointPrimaryModelIdentifier) ||
		canonicalAcceptedIdentifiers[0] ||
		safeDecodeURIComponent(modelId) ||
		decodedAcceptedIdentifiers[0] ||
		"model_id_here";
	const acceptedIdentifierList = useMemo(
		() =>
			Array.from(
				new Set([
					model,
					...canonicalAcceptedIdentifiers,
					...decodedAcceptedIdentifiers,
				]),
			).filter(Boolean),
		[model, canonicalAcceptedIdentifiers, decodedAcceptedIdentifiers],
	);
	const [selectedModelIdentifier, setSelectedModelIdentifier] = useState(model);

	useEffect(() => {
		if (!acceptedIdentifierList.includes(selectedModelIdentifier)) {
			setSelectedModelIdentifier(model);
		}
	}, [acceptedIdentifierList, model, selectedModelIdentifier]);

	const modelIdentifierInCode = acceptedIdentifierList.includes(
		selectedModelIdentifier,
	)
		? selectedModelIdentifier
		: model;
	const analyticsModelId = modelId ?? modelIdentifierInCode;
	const endpointPath = isModelMetadataQuickstart
		? "/models"
		: resolveGatewayPath(selectedEndpoint);
	const batchEndpointPath = resolveGatewayPath("batch.create");
	const activeEndpointPath = batchEnabled ? batchEndpointPath : endpointPath;
	const endpointUrl = `${BASE_URL}${activeEndpointPath}`;
	const routingPreference = resolveRoutingPreference(requestContext);
	const requestPayloadBase = isModelMetadataQuickstart
		? {}
		: applyRoutingPreferenceToPayload(
				buildExamplePayload(selectedEndpoint, modelIdentifierInCode),
				routingPreference,
			);
	const shouldIncludeServiceTier =
		supportsServiceTier && selectedServiceTier !== "standard";
	const requestPayload =
		shouldIncludeServiceTier && !batchEnabled
			? { ...requestPayloadBase, service_tier: selectedServiceTier }
			: requestPayloadBase;
	const batchLinePayload = shouldIncludeServiceTier
		? { ...requestPayloadBase, service_tier: selectedServiceTier }
		: requestPayloadBase;
	const batchPayload = {
		input_file_id: "file_abc123",
		endpoint: endpointPath,
		completion_window: "24h",
	};
	const payload = batchEnabled ? batchPayload : requestPayload;
	const payloadJson = JSON.stringify(payload, null, JSON_INDENT);
	const rawSdkPayloadJson = payloadJson;
	const payloadJsonStream = supportsStreaming
		? JSON.stringify({ ...requestPayload, stream: true }, null, JSON_INDENT)
		: payloadJson;
	const shouldStream = supportsStreaming && streamingEnabled;
	const activePayloadJson = shouldStream ? payloadJsonStream : payloadJson;
	const payloadObjectNode = formatEmbeddedObject(activePayloadJson, 4);
	const payloadJsonPython = jsonToPythonLiteral(activePayloadJson);
	const streamPayloadObjectNode = formatEmbeddedObject(payloadJsonStream, 4);
	const streamPayloadJsonPython = jsonToPythonLiteral(payloadJsonStream);
	const batchLineJson = JSON.stringify(
		{
			custom_id: "req_1",
			method: "POST",
			url: endpointPath,
			body: batchLinePayload,
		},
		null,
		JSON_INDENT,
	);
	const batchLineCommentTs = batchLineJson
		.split("\n")
		.map((line) => `// ${line}`)
		.join("\n");
	const batchLineCommentPy = batchLineJson
		.split("\n")
		.map((line) => `# ${line}`)
		.join("\n");
	const curlCommandLabel = batchEnabled
		? "Create a batch job"
		: shouldStream
			? "Send a streaming request"
			: "Send a request";
	const curlFlags = shouldStream ? "-N -s" : "-s";
	const curlQuickstart = isModelMetadataQuickstart
		? `# Get the catalog record, including unavailable models
curl --get ${endpointUrl} \\
  -H "Authorization: Bearer $PHASEO_API_KEY" \\
  --data-urlencode "model_id=${modelIdentifierInCode}" \\
  --data-urlencode "availability=all"`
		: `# 1) Set your key
export PHASEO_API_KEY="phaseo_v1_sk_..."

${batchEnabled ? `${batchLineCommentPy}

` : ""}# 2) ${curlCommandLabel}
curl ${curlFlags} ${endpointUrl} \\
-H "Authorization: Bearer $PHASEO_API_KEY" \\
-H "Content-Type: application/json" \\
-d '${activePayloadJson}'`;

	const normalizedEndpoint = normalizeEndpointValue(quickstartEndpoint);
	const openaiMethod = OPENAI_METHODS[normalizedEndpoint];
	const aiSdkPrompt = (() => {
		const payloadValue = requestPayloadBase as Record<string, unknown>;
		const input = payloadValue.input;
		if (typeof input === "string") return input;
		const messages = payloadValue.messages as
			| Array<{ role?: string; content?: string }>
			| undefined;
		const userMessage = messages?.find(
			(message) =>
				message?.role === "user" &&
				typeof message?.content === "string",
		);
		return userMessage?.content ?? "Give me one fun fact about cURL.";
	})();
	const aiSdkPromptLiteral = JSON.stringify(aiSdkPrompt);
	const phaseoMethod = PHASEO_METHODS[normalizedEndpoint] ?? null;
	const typescriptSdkResponseHandler =
		normalizedEndpoint === "audio.speech"
			? `const audio = await client.${phaseoMethod?.ts}({
${payloadObjectNode}
});

const audioBytes = await audio.arrayBuffer();
console.log(\`Generated speech bytes: \${audioBytes.byteLength}\`);`
			: normalizedEndpoint === "decisions"
				? `const decision = await client.${phaseoMethod?.ts}({
${payloadObjectNode}
});

console.log(JSON.stringify(decision.answers ?? decision, null, 2));`
			: `const response = await client.${phaseoMethod?.ts}({
${payloadObjectNode}
});

console.log(JSON.stringify(response, null, 2));`;
	const pythonSdkResponseHandler =
		normalizedEndpoint === "audio.speech"
			? `audio = client.${phaseoMethod?.py}(payload)

print(audio)`
			: normalizedEndpoint === "decisions"
				? `decision = client.${phaseoMethod?.py}(payload)

print(decision.get("answers", decision))`
			: `response = client.${phaseoMethod?.py}(payload)

print(response)`;

	const typescriptSdkUsage = isModelMetadataQuickstart
		? `import Phaseo from "@phaseo/sdk";

const client = new Phaseo({
  apiKey: process.env.PHASEO_API_KEY,
});

const models = await client.models.list({
  model_id: "${modelIdentifierInCode}",
  availability: "all",
});

console.log(models);`
		: normalizedEndpoint === "chat.completions"
			? shouldStream
				? `import Phaseo from '@phaseo/sdk';

const client = new Phaseo({
  apiKey: process.env.PHASEO_API_KEY,
});

let response = "";

for await (const chunk of client.streamChat({
${payloadObjectNode}
})) {
  if (chunk.text) {
    response += chunk.text;
    process.stdout.write(chunk.text);
  }

  if (chunk.reasoningTokens) {
    console.log("\\nReasoning tokens:", chunk.reasoningTokens);
  }
}`
				: `import Phaseo from '@phaseo/sdk';

const client = new Phaseo({
  apiKey: process.env.PHASEO_API_KEY,
});

const response = await client.generateText({
${payloadObjectNode}
});

console.log(response.choices?.[0]?.message?.content ?? response);`
			: normalizedEndpoint === "messages"
				? shouldStream
					? `import Phaseo from '@phaseo/sdk';

const client = new Phaseo({
  apiKey: process.env.PHASEO_API_KEY,
});

for await (const chunk of client.streamMessages({
${payloadObjectNode}
})) {
  if (chunk.text) {
    process.stdout.write(chunk.text);
  }

  if (chunk.reasoningTokens) {
    console.log("\\nReasoning tokens:", chunk.reasoningTokens);
  }
}`
					: `import Phaseo from '@phaseo/sdk';

const client = new Phaseo({
  apiKey: process.env.PHASEO_API_KEY,
});

const response = await client.messages.create({
${payloadObjectNode}
});

const messageText = response.content
  ?.find((item) => item.type === "text")
  ?.text;

console.log(messageText ?? response);`
			: normalizedEndpoint === "responses"
				? shouldStream
					? `import Phaseo from '@phaseo/sdk';

const client = new Phaseo({
  apiKey: process.env.PHASEO_API_KEY,
});

for await (const chunk of client.streamResponses({
${payloadObjectNode}
})) {
  if (chunk.text) {
    process.stdout.write(chunk.text);
  }

  if (chunk.reasoningTokens) {
    console.log("\\nReasoning tokens:", chunk.reasoningTokens);
  }
}`
					: `import Phaseo from '@phaseo/sdk';

const client = new Phaseo({
  apiKey: process.env.PHASEO_API_KEY,
});

const response = await client.generateResponse({
${payloadObjectNode}
});

const outputText = response.output
  ?.flatMap((item) => item.content ?? [])
  .find((item) => item.type === "output_text")
  ?.text;

console.log(outputText ?? response);`
				: normalizedEndpoint === "parse"
					? `import Phaseo from '@phaseo/sdk';

const client = new Phaseo({
  apiKey: process.env.PHASEO_API_KEY,
});

const response = await client.parse.create({
${payloadObjectNode}
});

console.log(response.pages);`
				: phaseoMethod
					? `import Phaseo from '@phaseo/sdk';

const client = new Phaseo({
  apiKey: process.env.PHASEO_API_KEY,
});

${typescriptSdkResponseHandler}`
					: null;

	const aiSdkUsage = AI_SDK_ENDPOINTS.has(normalizedEndpoint)
		? shouldStream
			? `import { streamText } from "ai";
import { phaseo } from "@phaseo/ai-sdk-provider";

const { textStream } = streamText({
  model: phaseo("${model}"),
  prompt: ${aiSdkPromptLiteral},
});

for await (const chunk of textStream) {
  process.stdout.write(chunk);
}`
			: `import { generateText } from "ai";
import { phaseo } from "@phaseo/ai-sdk-provider";

const { text } = await generateText({
  model: phaseo("${model}"),
  prompt: ${aiSdkPromptLiteral},
});

console.log(text);`
		: null;

	const agentSdkTsUsage = AI_SDK_ENDPOINTS.has(normalizedEndpoint)
		? `import {
  createAgent,
  createGatewayAgentClient,
} from "@phaseo/agent-sdk";

const agent = createAgent({
  id: "quickstart-agent",
  model: "${model}",
  instructions: "Answer concisely and helpfully.",
});

const result = await agent.run({
  input: ${aiSdkPromptLiteral},
  client: createGatewayAgentClient({
    clientOptions: {
      apiKey: process.env.PHASEO_API_KEY!,
    },
  }),
});

console.log(result.output);`
		: null;

	const agentSdkPythonUsage = AI_SDK_ENDPOINTS.has(normalizedEndpoint)
		? `from phaseo_agent import create_agent, create_gateway_agent_client

agent = create_agent({
    "id": "quickstart-agent",
    "model": "${model}",
    "instructions": "Answer concisely and helpfully.",
})

result = agent.run(
    input=${aiSdkPromptLiteral},
    client=create_gateway_agent_client(),
)

print(result.output)`
		: null;

	const agentSdkGoUsage = AI_SDK_ENDPOINTS.has(normalizedEndpoint)
		? `package main

import (
  "context"
  "fmt"

  phaseoagent "github.com/phaseoteam/Phaseo/packages/sdk/agent-sdk-go"
)

func main() {
  client, err := phaseoagent.CreateGatewayAgentClient(phaseoagent.GatewayAgentClientOptions{})
  if err != nil {
    panic(err)
  }

  agent := phaseoagent.CreateAgent(phaseoagent.AgentDefinition{
    ID:           "quickstart-agent",
    Model:        "${model}",
    Instructions: "Answer concisely and helpfully.",
  })

  result, err := agent.Run(context.Background(), phaseoagent.RunOptions{
    Input:  ${aiSdkPromptLiteral},
    Client: client,
  })
  if err != nil {
    panic(err)
  }

  fmt.Println(result.Output)
}`
		: null;

	const agentSdkCsharpUsage = AI_SDK_ENDPOINTS.has(normalizedEndpoint)
		? `using PhaseoAgentSdk;

var agent = AgentSdk.CreateAgent(new AgentDefinition
{
    Id = "quickstart-agent",
    Model = "${model}",
    Instructions = "Answer concisely and helpfully."
});

var result = await agent.Run(new RunOptions
{
    Input = ${aiSdkPromptLiteral},
    Client = AgentSdk.CreateGatewayAgentClient(),
});

Console.WriteLine(result.Output);`
		: null;

	const agentSdkPhpUsage = AI_SDK_ENDPOINTS.has(normalizedEndpoint)
		? `<?php
require "vendor/autoload.php";

use Phaseo\\AgentSdk\\AgentDefinition;
use Phaseo\\AgentSdk\\AgentSdk;

$agent = AgentSdk::createAgent(new AgentDefinition(
    id: "quickstart-agent",
    model: "${model}",
    instructions: "Answer concisely and helpfully."
));

$result = $agent->run(
    input: ${aiSdkPromptLiteral},
    client: AgentSdk::createGatewayAgentClient()
);

echo $result->output . PHP_EOL;`
		: null;

	const agentSdkRubyUsage = AI_SDK_ENDPOINTS.has(normalizedEndpoint)
		? `require "phaseo_agent_sdk"

agent = PhaseoAgentSdk.create_agent(
  id: "quickstart-agent",
  model: "${model}",
  instructions: "Answer concisely and helpfully."
)

client = PhaseoAgentSdk.create_gateway_agent_client

result = agent.run(
  input: ${aiSdkPromptLiteral},
  client: client
)

puts result.output`
		: null;

	const pythonSdkUsage = isModelMetadataQuickstart
		? `import os
from phaseo import Phaseo

client = Phaseo(api_key=os.environ["PHASEO_API_KEY"])

models = client.models.list({
    "model_id": "${modelIdentifierInCode}",
    "availability": "all",
})

print(models)`
		: normalizedEndpoint === "chat.completions"
			? shouldStream
				? `import os
from phaseo import Phaseo

client = Phaseo(api_key=os.environ.get("PHASEO_API_KEY"))

payload = ${payloadJsonPython}

response = ""
for chunk in client.stream_chat(payload):
    if chunk.get("text"):
        response += chunk["text"]
        print(chunk["text"], end="", flush=True)
    if chunk.get("reasoning_tokens"):
        print("\\nReasoning tokens:", chunk["reasoning_tokens"])`
				: `import os
from phaseo import Phaseo

client = Phaseo(api_key=os.environ.get("PHASEO_API_KEY"))

payload = ${payloadJsonPython}
response = client.generate_text(payload)

print(response.get("choices", [{}])[0].get("message", {}).get("content", response))`
			: normalizedEndpoint === "messages"
				? shouldStream
					? `import os
from phaseo import Phaseo

client = Phaseo(api_key=os.environ.get("PHASEO_API_KEY"))

payload = ${payloadJsonPython}

for chunk in client.stream_message(payload):
    if chunk.get("text"):
        print(chunk["text"], end="", flush=True)
    if chunk.get("reasoning_tokens"):
        print("\\nReasoning tokens:", chunk["reasoning_tokens"])`
					: `import os
from phaseo import Phaseo

client = Phaseo(api_key=os.environ.get("PHASEO_API_KEY"))

payload = ${payloadJsonPython}
response = client.messages.create(payload)

message_text = next(
    (
        item.get("text")
        for item in response.get("content", [])
        if item.get("type") == "text"
    ),
    None,
)

print(message_text or response)`
			: normalizedEndpoint === "responses"
				? shouldStream
					? `import os
from phaseo import Phaseo

client = Phaseo(api_key=os.environ.get("PHASEO_API_KEY"))

payload = ${payloadJsonPython}

for chunk in client.stream_responses(payload):
    if chunk.get("text"):
        print(chunk["text"], end="", flush=True)
    if chunk.get("reasoning_tokens"):
        print("\\nReasoning tokens:", chunk["reasoning_tokens"])`
					: `import os
from phaseo import Phaseo

client = Phaseo(api_key=os.environ.get("PHASEO_API_KEY"))

payload = ${payloadJsonPython}
response = client.generate_response(payload)

output_text = next(
    (
        content_item.get("text")
        for item in response.get("output", [])
        for content_item in item.get("content", [])
        if content_item.get("type") == "output_text"
    ),
    None,
)

print(output_text or response)`
				: phaseoMethod
					? `import os
from phaseo import Phaseo

client = Phaseo(api_key=os.environ.get("PHASEO_API_KEY"))

payload = ${payloadJsonPython}
${pythonSdkResponseHandler}`
					: null;

	const javaSdkUsage = buildJavaSdkQuickstart({
		path: activeEndpointPath,
		payloadJson: activePayloadJson,
		streaming: shouldStream,
		modelId: isModelMetadataQuickstart ? modelIdentifierInCode : undefined,
	});

	const goSdkUsage = isModelMetadataQuickstart
		? `package main

import (
  "context"
  "encoding/json"
  "fmt"

  phaseo "github.com/phaseoteam/Phaseo/packages/sdk/sdk-go/v3"
)

func main() {
  client, err := phaseo.NewPhaseoFromEnv()
  if err != nil {
    panic(err)
  }

  models, err := client.GetModels(context.Background(), map[string]string{
    "model_id": "${modelIdentifierInCode}",
    "availability": "all",
  })
  if err != nil {
    panic(err)
  }

  output, _ := json.MarshalIndent(models, "", "  ")
  fmt.Println(string(output))
}`
		: normalizedEndpoint === "chat.completions"
		? `package main

import (
  "context"
  "encoding/json"
  "fmt"

  phaseo "github.com/phaseoteam/Phaseo/packages/sdk/sdk-go/v3"
)

func main() {
  client, err := phaseo.NewPhaseoFromEnv()
  if err != nil {
    panic(err)
  }

  payloadJSON := \`${rawSdkPayloadJson}\`
  var payload phaseo.ChatCompletionsRequest
  if err := json.Unmarshal([]byte(payloadJSON), &payload); err != nil {
    panic(err)
  }

  ${shouldStream ? `err = client.StreamChat(context.Background(), payload, func(chunk phaseo.StreamChunk) error {
    if chunk.Text != "" {
      fmt.Print(chunk.Text)
    }
    if chunk.ReasoningTokens != nil {
      fmt.Printf("\\nReasoning tokens: %d\\n", *chunk.ReasoningTokens)
    }
    return nil
  })
  if err != nil {
    panic(err)
  }` : `response, err := client.GenerateText(context.Background(), payload)
  if err != nil {
    panic(err)
  }

  formatted, err := json.MarshalIndent(response, "", "  ")
  if err != nil {
    panic(err)
  }

  fmt.Println(string(formatted))`}
}`
		: normalizedEndpoint === "responses"
			? `package main

import (
  "context"
  "encoding/json"
  "fmt"

  phaseo "github.com/phaseoteam/Phaseo/packages/sdk/sdk-go/v3"
)

func main() {
  client, err := phaseo.NewPhaseoFromEnv()
  if err != nil {
    panic(err)
  }

  payloadJSON := \`${rawSdkPayloadJson}\`
  var payload phaseo.ResponsesRequest
  if err := json.Unmarshal([]byte(payloadJSON), &payload); err != nil {
    panic(err)
  }

  ${shouldStream ? `err = client.StreamResponses(context.Background(), payload, func(chunk phaseo.StreamChunk) error {
    if chunk.Text != "" {
      fmt.Print(chunk.Text)
    }
    if chunk.ReasoningTokens != nil {
      fmt.Printf("\\nReasoning tokens: %d\\n", *chunk.ReasoningTokens)
    }
    return nil
  })
  if err != nil {
    panic(err)
  }` : `response, err := client.GenerateResponse(context.Background(), payload)
  if err != nil {
    panic(err)
  }

  formatted, err := json.MarshalIndent(response, "", "  ")
  if err != nil {
    panic(err)
  }

  fmt.Println(string(formatted))`}
}`
			: `package main

import (
  "context"
  "encoding/json"
  "fmt"

  phaseo "github.com/phaseoteam/Phaseo/packages/sdk/sdk-go/v3"
)

func main() {
  client, err := phaseo.NewPhaseoFromEnv()
  if err != nil {
    panic(err)
  }

  payloadJSON := \`${rawSdkPayloadJson}\`
  var payload map[string]any
  if err := json.Unmarshal([]byte(payloadJSON), &payload); err != nil {
    panic(err)
  }

  ${shouldStream ? `err = client.StreamMessages(context.Background(), payload, func(chunk phaseo.StreamChunk) error {
    if chunk.Text != "" {
      fmt.Print(chunk.Text)
    }
    if chunk.ReasoningTokens != nil {
      fmt.Printf("\\nReasoning tokens: %d\\n", *chunk.ReasoningTokens)
    }
    return nil
  })
  if err != nil {
    panic(err)
  }` : `response, err := client.CreateAnthropicMessage(context.Background(), payload)
  if err != nil {
    panic(err)
  }

  formatted, err := json.MarshalIndent(response, "", "  ")
  if err != nil {
    panic(err)
  }

  fmt.Println(string(formatted))`}
}`;

	const csharpSdkUsage = isModelMetadataQuickstart
		? `using System.Collections.Generic;
using System.Text.Json;
using PhaseoSdk;

var client = new Phaseo(Environment.GetEnvironmentVariable("PHASEO_API_KEY"));
var models = await client.ListModels(new Dictionary<string, string>
{
    ["model_id"] = "${modelIdentifierInCode}",
    ["availability"] = "all",
});

Console.WriteLine(JsonSerializer.Serialize(models, new JsonSerializerOptions
{
    WriteIndented = true,
}));`
		: `using System.Collections.Generic;
using System.Text.Json;
using PhaseoSdk;

var client = new Phaseo();
var payload = JsonSerializer.Deserialize<Dictionary<string, object>>("""
${rawSdkPayloadJson}
""");

${shouldStream ? `await foreach (var chunk in client.${
	normalizedEndpoint === "chat.completions"
		? "StreamChat"
		: normalizedEndpoint === "responses"
			? "StreamResponses"
			: "StreamMessages"
}(payload!))
{
    if (!string.IsNullOrEmpty(chunk.Text))
    {
        Console.Write(chunk.Text);
    }
    if (chunk.ReasoningTokens is not null)
    {
        Console.WriteLine($"\\nReasoning tokens: {chunk.ReasoningTokens}");
    }
}` : `var response = await client.${
	normalizedEndpoint === "chat.completions"
		? "GenerateText"
		: normalizedEndpoint === "responses"
			? "GenerateResponse"
			: "CreateAnthropicMessage"
}(payload!);

Console.WriteLine(JsonSerializer.Serialize(response, new JsonSerializerOptions
{
    WriteIndented = true
}));`}`;

	const phpSdkUsage = isModelMetadataQuickstart
		? `<?php
require 'vendor/autoload.php';

use Phaseo\\Sdk\\Phaseo;

$client = new Phaseo(getenv('PHASEO_API_KEY'));
$models = $client->listModels([
    'model_id' => '${modelIdentifierInCode}',
    'availability' => 'all',
]);

echo json_encode($models, JSON_PRETTY_PRINT | JSON_UNESCAPED_SLASHES), PHP_EOL;`
		: `<?php
require 'vendor/autoload.php';

use Phaseo\\Sdk\\Phaseo;

$client = new Phaseo(apiKey: getenv('PHASEO_API_KEY'));
$payload = json_decode(<<<'JSON'
${rawSdkPayloadJson}
JSON, true, 512, JSON_THROW_ON_ERROR);

${shouldStream ? `foreach ($client->${
	normalizedEndpoint === "chat.completions"
		? "streamChat"
		: normalizedEndpoint === "responses"
			? "streamResponses"
			: "streamMessages"
}($payload) as $chunk) {
    if ($chunk['text'] !== '') {
        echo $chunk['text'];
    }
    if ($chunk['reasoning_tokens'] !== null) {
        echo "\\nReasoning tokens: " . $chunk['reasoning_tokens'] . PHP_EOL;
    }
}` : `$response = $client->${
	normalizedEndpoint === "chat.completions"
		? "generateText"
		: normalizedEndpoint === "responses"
			? "generateResponse"
			: "createAnthropicMessage"
}($payload);

echo json_encode($response, JSON_PRETTY_PRINT | JSON_UNESCAPED_SLASHES), PHP_EOL;`}`;

	const rubySdkUsage = isModelMetadataQuickstart
		? `require "json"
require "phaseo_sdk"

client = PhaseoSdk::Phaseo.new(api_key: ENV.fetch("PHASEO_API_KEY"))
models = client.list_models(
  "model_id" => "${modelIdentifierInCode}",
  "availability" => "all"
)

puts JSON.pretty_generate(models)`
		: `require "json"
require "phaseo_sdk"

client = PhaseoSdk::Phaseo.new
payload = JSON.parse(<<~JSON)
${rawSdkPayloadJson}
JSON

${shouldStream ? `client.${
	normalizedEndpoint === "chat.completions"
		? "stream_chat"
		: normalizedEndpoint === "responses"
			? "stream_responses"
			: "stream_messages"
}(payload).each do |chunk|
  print chunk["text"] unless chunk["text"].to_s.empty?
  puts "\\nReasoning tokens: #{chunk["reasoning_tokens"]}" if chunk["reasoning_tokens"]
end` : `response = client.${
	normalizedEndpoint === "chat.completions"
		? "generate_text"
		: normalizedEndpoint === "responses"
			? "generate_response"
			: "create_anthropic_message"
}(payload)

puts JSON.pretty_generate(response)`}`;

	const nodeFetchQuickstart = isModelMetadataQuickstart
		? `const query = new URLSearchParams({
  model_id: "${modelIdentifierInCode}",
  availability: "all",
});

const response = await fetch(
  "https://api.phaseo.app/v1/models?" + query.toString(),
  {
    headers: {
      Authorization: "Bearer " + process.env.PHASEO_API_KEY,
    },
  },
);

if (!response.ok) throw new Error("Failed to retrieve model metadata");

console.log(await response.json());`
		: `// 1) Set your key
const apiKey = process.env.PHASEO_API_KEY;

${batchEnabled ? `${batchLineCommentTs}

` : ""}// 2) ${curlCommandLabel}
const res = await fetch("${endpointUrl}", {
    method: "POST",
    headers: {
        "Content-Type": "application/json",
        "Authorization": \`Bearer \${apiKey}\`,
    },
    body: JSON.stringify({
${payloadObjectNode}
    }),
});

if (!res.ok) {
  throw new Error(await res.text());
}

const data = await res.json();

${
	normalizedEndpoint === "responses"
		? `const outputText = data.output
  ?.flatMap((item) => item?.content ?? [])
  .find((item) => item?.type === "output_text")
  ?.text;

console.log(outputText ?? JSON.stringify(data, null, 2));`
		: normalizedEndpoint === "messages"
			? `const messageText = data.content
  ?.find((item) => item?.type === "text")
  ?.text;

console.log(messageText ?? JSON.stringify(data, null, 2));`
			: normalizedEndpoint === "decisions"
				? `console.log(data.answers ?? JSON.stringify(data, null, 2));`
			: `console.log(
  data.choices?.[0]?.message?.content ?? JSON.stringify(data, null, 2),
);`
}`;

	const nodeFetchStreamingQuickstart = `// 1) Set your key
const apiKey = process.env.PHASEO_API_KEY;

// 2) Send a streaming request
const res = await fetch("${endpointUrl}", {
    method: "POST",
    headers: {
        "Content-Type": "application/json",
        "Authorization": \`Bearer \${apiKey}\`,
    },
    body: JSON.stringify({
${streamPayloadObjectNode}
    }),
});

if (!res.body) {
  throw new Error("No streaming body from server");
}

const reader = res.body.getReader();
const decoder = new TextDecoder();
let buffer = "";

function textFromEvent(event) {
  if (Array.isArray(event.choices)) {
    return event.choices
      .map((choice) => choice?.delta?.content ?? "")
      .join("");
  }
  if (typeof event.delta === "string") return event.delta;
  if (typeof event.text === "string") return event.text;
  if (typeof event.output_text === "string") return event.output_text;
  if (typeof event.response?.output_text === "string") {
    return event.response.output_text;
  }
  if (typeof event.delta?.text === "string") return event.delta.text;
  if (typeof event.content_block?.text === "string") {
    return event.content_block.text;
  }
  return "";
}

function processLine(line) {
  if (!line.startsWith("data:")) return;
  const payload = line.slice("data:".length).trim();
  if (!payload || payload === "[DONE]") return;
  const text = textFromEvent(JSON.parse(payload));
  if (text) process.stdout.write(text);
}
while (true) {
  const { value, done } = await reader.read();
  if (done) break;
  buffer += decoder.decode(value, { stream: true });
  const lines = buffer.split(/\\r?\\n/);
  buffer = lines.pop() ?? "";
  for (const line of lines) processLine(line.trim());
}
if (buffer) processLine(buffer.trim());`;

	const pythonRequestsQuickstart = isModelMetadataQuickstart
		? `import os
import requests

response = requests.get(
    "https://api.phaseo.app/v1/models",
    headers={"Authorization": f"Bearer {os.environ['PHASEO_API_KEY']}"},
    params={
        "model_id": "${modelIdentifierInCode}",
        "availability": "all",
    },
)
response.raise_for_status()

print(response.json())`
		: `# Import os and requests libraries
import os
import requests

# Get your API key
API_KEY = os.environ.get("PHASEO_API_KEY")

${batchEnabled ? `${batchLineCommentPy}

` : ""}# ${curlCommandLabel}
url = "${endpointUrl}"
payload = ${payloadJsonPython}

resp = requests.post(url, json=payload, headers={
    "Authorization": f"Bearer {API_KEY}",
    "Content-Type": "application/json",
})
resp.raise_for_status()

data = resp.json()

${
	normalizedEndpoint === "responses"
		? `output_text = next(
    (
        content_item.get("text")
        for item in data.get("output", [])
        for content_item in item.get("content", [])
        if content_item.get("type") == "output_text"
    ),
    None,
)

print(output_text or data)`
		: normalizedEndpoint === "messages"
			? `message_text = next(
    (
        item.get("text")
        for item in data.get("content", [])
        if item.get("type") == "text"
    ),
    None,
)

print(message_text or data)`
		: normalizedEndpoint === "decisions"
			? `print(data.get("answers", data))`
		: `print(data.get("choices", [])[0].get("message", {}).get("content") if data.get("choices") else data)`
}`;

	const pythonRequestsStreamingQuickstart = `# Import json, os and requests libraries
import json
import os
import requests

# Get your API key
API_KEY = os.environ.get("PHASEO_API_KEY")

# Send a streaming request
url = "${endpointUrl}"
payload = ${streamPayloadJsonPython}

with requests.post(url, json=payload, headers={
    "Authorization": f"Bearer {API_KEY}",
    "Content-Type": "application/json",
}, stream=True) as resp:
    resp.raise_for_status()

    def text_from_event(event):
        if isinstance(event.get("choices"), list):
            return "".join(
                choice.get("delta", {}).get("content", "")
                for choice in event["choices"]
            )
        if isinstance(event.get("delta"), str):
            return event["delta"]
        if isinstance(event.get("text"), str):
            return event["text"]
        if isinstance(event.get("output_text"), str):
            return event["output_text"]
        if isinstance(event.get("response", {}).get("output_text"), str):
            return event["response"]["output_text"]
        if isinstance(event.get("delta"), dict) and isinstance(event["delta"].get("text"), str):
            return event["delta"]["text"]
        if isinstance(event.get("content_block", {}).get("text"), str):
            return event["content_block"]["text"]
        return ""

    for line in resp.iter_lines(decode_unicode=True):
        if not line or not line.startswith("data:"):
            continue
        payload_line = line.removeprefix("data:").strip()
        if not payload_line or payload_line == "[DONE]":
            continue
        text = text_from_event(json.loads(payload_line))
        if text:
            print(text, end="", flush=True)`;

	const openaiPythonUsage = openaiMethod
		? `import os
from openai import OpenAI

client = OpenAI(
    api_key=os.environ.get("PHASEO_API_KEY"),
    base_url="${BASE_URL}",
)

payload = ${payloadJsonPython}
response = client.${openaiMethod.py}(**payload)

print(response)`
		: null;

	const openaiNodeUsage = openaiMethod
		? `import OpenAI from 'openai';

const client = new OpenAI({
  apiKey: process.env.PHASEO_API_KEY,
  baseURL: '${BASE_URL}',
});

const response = await client.${openaiMethod.ts}({
${payloadObjectNode}
});

console.log(response);`
		: null;

	const anthropicPythonUsage =
		normalizedEndpoint === "messages"
			? `import os
from anthropic import Anthropic

client = Anthropic(
    auth_token=os.environ.get("PHASEO_API_KEY"),
    base_url="${ANTHROPIC_SDK_BASE_URL}",
)

payload = ${payloadJsonPython}
response = client.messages.create(**payload)

print(response)`
			: null;

	const anthropicNodeUsage =
		normalizedEndpoint === "messages"
			? `import Anthropic from "@anthropic-ai/sdk";

const client = new Anthropic({
  apiKey: null,
  authToken: process.env.PHASEO_API_KEY,
  baseURL: "${ANTHROPIC_SDK_BASE_URL}",
});

const response = await client.messages.create({
${payloadObjectNode}
});

console.log(response);`
			: null;
	const selectedLanguageLabel = selectedLanguageOption?.label ?? t("selectedLanguage");
	const selectedEndpointLabel =
		selectedEndpointOption?.label ?? t("selectedEndpoint");
	const selectedLanguageVariantLabel =
		LANGUAGE_VARIANT_LABELS[selectedLanguage] ?? selectedLanguageLabel;
	const serviceTierLabel = t(
		selectedServiceTier === "priority"
			? "tierFast"
			: selectedServiceTier === "standard"
				? "tierStandard"
				: "tierFlex",
	);
	const docsLinks = Array.from(
		new Map(
			[
				LANGUAGE_DOCS_BY_VALUE[selectedLanguage] ?? null,
				ENDPOINT_DOCS_BY_VALUE[selectedEndpoint] ?? null,
				shouldIncludeServiceTier
					? { label: t("serviceTiersDocs"), href: SERVICE_TIERS_DOCS_HREF }
					: null,
				shouldStream
					? { label: t("streaming"), href: STREAMING_DOCS_HREF }
					: null,
			]
				.filter(
					(link): link is { label: string; href: string } => Boolean(link),
				)
				.map((link) => {
					const href = getLocalizedDocsHref(locale, link.href);
					return [href, { ...link, href }] as const;
				}),
		).values(),
	);
	const requestModeLabel = batchEnabled
		? t("batchRequest", { endpoint: selectedEndpointLabel })
		: shouldStream
			? t("streamingRequestMode", { tier: serviceTierLabel })
			: supportsServiceTier
				? t("tierRequestMode", { tier: serviceTierLabel })
				: t("standardRequestMode");
	const requiresByok = !isModelMetadataQuickstart && byokOnlyProviders.length > 0;
	const requestStep = requiresByok ? 3 : 2;

	return (
		<section className="space-y-4">
			{showHeader ? (
				<header className="space-y-1">
					<h2 className="flex items-center gap-2 text-xl font-semibold tracking-tight">
						<TerminalSquare className="h-5 w-5 text-primary" />
						{t("title")}
					</h2>
					<p className="text-sm text-muted-foreground">
						{t("description")}
					</p>
				</header>
			) : null}
			<div className="space-y-4">
				{isModelMetadataQuickstart ? null : (
					<>
						<AgentPromptPanel
							modelId={modelIdentifierInCode}
							endpointPath={endpointPath}
							serviceTier={shouldIncludeServiceTier ? selectedServiceTier : null}
							providerSort={routingPreference?.routingMode ?? null}
							byokProviders={byokOnlyProviders}
							analyticsModelId={analyticsModelId}
						/>
						<p className="border-t border-border/70 pt-4 text-sm font-medium text-muted-foreground">
							{t("manualSetup")}
						</p>
					</>
				)}
				<div className="space-y-3">
					<div className="flex items-center gap-3">
						<Badge
							variant="outline"
							className="flex h-7 w-7 items-center justify-center rounded-full p-0 text-xs"
						>
							1
						</Badge>
						<h3 className="text-base font-semibold">{t("getApiKey")}</h3>
					</div>
					<div className="space-y-2">
						<div className="flex flex-wrap items-center gap-2 text-sm text-muted-foreground">
							<span>{t("createApiKeyIn")}</span>
							<Link
								href="/settings/keys"
								onClick={() =>
									captureProductEvent("quickstart_api_key_clicked", {
										model_id: analyticsModelId,
									})
								}
								className="inline-flex items-center overflow-hidden rounded-md border border-border/80 bg-background text-foreground shadow-xs transition-colors hover:bg-muted/40"
							>
								<span className="inline-flex items-center gap-1 px-2 py-0.5 text-xs">
									<Settings2 className="h-3 w-3" />
										{t("settings")}
								</span>
								<span className="h-4 w-px bg-border/80" />
								<span className="inline-flex items-center gap-1 px-2 py-0.5 text-xs">
									<KeyRound className="h-3 w-3" />
										{t("keys")}
								</span>
							</Link>
							<span>{t("andStoreItAs")}</span>
							<code className="rounded bg-muted px-1.5 py-0.5 text-xs font-mono">
								PHASEO_API_KEY
							</code>
						</div>
						<div className="flex min-w-0 items-center justify-between gap-3 rounded-xl border bg-zinc-950 px-3 py-2 shadow-inner dark:bg-black/40">
							<code className="min-w-0 overflow-x-auto whitespace-nowrap font-mono text-xs">
								<span className="text-pink-400">export</span>{" "}
								<span className="text-sky-300">PHASEO_API_KEY</span>
								<span className="text-zinc-500">=</span>
								<span className="text-emerald-300">your_key_here</span>
							</code>
							<Button
								type="button"
								variant="outline"
								size="sm"
								className="h-8 shrink-0 gap-1.5 rounded-md border-white/15 bg-white/5 px-3 text-xs text-zinc-200 hover:bg-white/10 hover:text-white"
								onClick={async () => {
									if (!(await writeClipboardText("export PHASEO_API_KEY=your_key_here"))) return;
									setApiKeyCommandCopied(true);
									captureProductEvent("quickstart_code_copied", {
										code_kind: "api_key_environment",
										endpoint: selectedEndpoint,
										language: "bash",
										model_id: analyticsModelId,
									});
								}}
							>
								{apiKeyCommandCopied ? (
									<Check className="h-3.5 w-3.5" />
								) : (
									<Copy className="h-3.5 w-3.5" />
								)}
								{apiKeyCommandCopied ? t("copied") : t("copy")}
							</Button>
						</div>
						<Alert className="rounded-lg border-amber-200 bg-amber-50 py-2 text-amber-950 dark:border-amber-900/60 dark:bg-amber-900/20 dark:text-amber-50">
							<Shield className="h-4 w-4 text-amber-700 dark:text-amber-300" />
							<AlertTitle className="sr-only">{t("protectApiKey")}</AlertTitle>
							<AlertDescription className="text-sm text-amber-900/90 dark:text-amber-100/90">
								{t("protectApiKeyDescription")}
							</AlertDescription>
						</Alert>
					</div>
				</div>

				{requiresByok ? (
					<div className="space-y-3 border-t border-border/70 pt-4">
						<div className="flex items-center gap-3">
							<Badge
								variant="outline"
								className="flex h-7 w-7 items-center justify-center rounded-full p-0 text-xs"
							>
								2
							</Badge>
							<h3 className="text-base font-semibold">{t("addProviderKey")}</h3>
						</div>
						<div className="flex flex-col gap-3 rounded-lg border border-border/70 bg-muted/20 p-3 sm:flex-row sm:items-center sm:justify-between">
							<div className="flex min-w-0 items-start gap-3">
								<div className="mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border bg-background text-muted-foreground">
									<KeyRound className="h-4 w-4" />
								</div>
								<div>
									<p className="text-sm font-medium">{t("providerKeyRequired")}</p>
									<p className="mt-0.5 text-sm text-muted-foreground">
										{t("byokCredential", {providers: new Intl.ListFormat(locale, {style: "long", type: "disjunction"}).format(byokOnlyProviders.map((provider) => provider.providerName))})}
									</p>
								</div>
							</div>
							<div className="flex shrink-0 flex-wrap gap-2 pl-11 sm:pl-0">
								{byokOnlyProviders.map((provider) => (
									<Button key={provider.providerId} asChild size="sm" variant="outline" className="bg-background">
										<Link href={`/settings/byok/${provider.providerId}`}>
											{t("addNamedProviderKey", {provider: provider.providerName})}
										</Link>
									</Button>
								))}
							</div>
						</div>
					</div>
				) : null}

				<div className="space-y-3 border-t border-border/70 pt-4">
					<div className="flex items-center gap-3">
						<Badge
							variant="outline"
							className="flex h-7 w-7 items-center justify-center rounded-full p-0 text-xs"
						>
							{requestStep}
						</Badge>
						<h3 className="text-base font-semibold">
							{isModelMetadataQuickstart
								? t("retrieveModelMetadata")
								: t("sendRequest")}
						</h3>
					</div>
					<div className="min-w-0 space-y-3">
						<div className="space-y-1">
							<p className="text-sm text-muted-foreground">
								{isModelMetadataQuickstart
									? t("retrieveModelMetadataDescription")
									: t("sendRequestDescription")}
							</p>
						</div>

						<QuickstartUsageSection
							analyticsModelId={analyticsModelId}
							modelIdentifierInCode={modelIdentifierInCode}
							acceptedIdentifiers={acceptedIdentifierList}
							onSelectModelIdentifier={setSelectedModelIdentifier}
						supportedParameters={supportedParameters}
						selectedEndpointLabel={selectedEndpointLabel}
						selectedEndpointValue={selectedEndpoint}
						endpointOptions={availableEndpoints.map((option) => ({
							value: option.value,
							label: option.label,
						}))}
						showEndpointControl={!isModelMetadataQuickstart}
						selectedLanguage={selectedLanguage}
						selectedLanguageLabel={`${selectedLanguageFamily?.label ?? selectedLanguageLabel} · ${selectedLanguageVariantLabel}`}
						selectedLanguageFamilyId={selectedLanguageFamily?.id ?? "typescript"}
						availableLanguageFamilies={availableLanguageFamilies}
						secondaryLanguageOptions={secondaryLanguageOptions}
						supportsStreaming={supportsStreaming}
						showStreamingControl={!isModelMetadataQuickstart}
						supportsServiceTier={supportsServiceTier}
						streamingEnabled={streamingEnabled}
						selectedServiceTier={selectedServiceTier}
						docsLinks={docsLinks}
						requestModeLabel={requestModeLabel}
						serviceTierDocsHref={supportsServiceTier ? getLocalizedDocsHref(locale, SERVICE_TIERS_DOCS_HREF) : null}
						streamingDocsHref={shouldStream ? getLocalizedDocsHref(locale, STREAMING_DOCS_HREF) : null}
						onSelectEndpoint={(value) => {
							setSelectedEndpoint(value);
							captureProductEvent("quickstart_endpoint_selected", {
								endpoint: value,
								model_id: analyticsModelId,
							});
						}}
						onSelectLanguageFamily={(familyId) => {
							const family = availableLanguageFamilies.find(
								(candidate) => candidate.id === familyId,
							);
							if (family) {
								setSelectedLanguage(family.options[0].value);
							}
						}}
						onSelectLanguage={setSelectedLanguage}
						onSelectServiceTier={setSelectedServiceTier}
						onToggleStreaming={setStreamingEnabled}
						curlQuickstart={curlQuickstart}
						typescriptSdkUsage={typescriptSdkUsage}
						aiSdkUsage={aiSdkUsage}
						agentSdkTsUsage={agentSdkTsUsage}
						agentSdkPythonUsage={agentSdkPythonUsage}
						agentSdkGoUsage={agentSdkGoUsage}
						agentSdkCsharpUsage={agentSdkCsharpUsage}
						agentSdkPhpUsage={agentSdkPhpUsage}
						agentSdkRubyUsage={agentSdkRubyUsage}
						pythonSdkUsage={pythonSdkUsage}
						goSdkUsage={goSdkUsage}
						javaSdkUsage={javaSdkUsage}
						csharpSdkUsage={csharpSdkUsage}
						phpSdkUsage={phpSdkUsage}
						rubySdkUsage={rubySdkUsage}
						nodeFetchQuickstart={nodeFetchQuickstart}
						nodeFetchStreamingQuickstart={nodeFetchStreamingQuickstart}
						pythonRequestsQuickstart={pythonRequestsQuickstart}
						pythonRequestsStreamingQuickstart={pythonRequestsStreamingQuickstart}
						openaiPythonUsage={openaiPythonUsage}
						openaiNodeUsage={openaiNodeUsage}
						anthropicPythonUsage={anthropicPythonUsage}
						anthropicNodeUsage={anthropicNodeUsage}
						/>
						{isModelMetadataQuickstart ? null : (
							<EndpointRoutesTable
								endpointRoutes={endpointRoutes}
								selectedEndpoint={selectedEndpoint}
								showAllEndpointRoutes={showAllEndpointRoutes}
								onToggleShowAllEndpointRoutes={() =>
									setShowAllEndpointRoutes((current) => !current)
								}
							/>
						)}
					</div>
				</div>
			</div>
		</section>
	);
}
