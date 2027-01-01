import type {
  AnthropicMessagesRequest,
  AnthropicMessagesResponse,
  AudioSpeechRequest,
  AudioTranscriptionRequest,
  AudioTranscriptionResponse,
  AudioTranslationRequest,
  AudioTranslationResponse,
  BatchBillingSummary,
  BatchRequest,
  BatchResponse,
  ChatCompletionsRequest,
  ChatCompletionsResponse,
  ChatMessage,
  DataModel,
  FileResponse as FileObject,
  GenerationResponse,
  ImagesEditRequest,
  ImagesEditResponse,
  ImagesGenerationRequest,
  ImagesGenerationResponse,
  ListFilesResponse as FileListResponse,
  ModelEndpointsResponse,
  ModelId as OapiModelId,
  ModerationsRequest,
  ModerationsResponse,
  ThreeDGenerationRequest,
  ThreeDJob,
  ThreeDContent,
  MusicGenerateRequest,
  MusicGenerateResponse,
  OcrRequest,
  OcrResponse,
  ParseRequest,
  ParseResponse,
  RerankRequest,
  RerankResponse,
  ResponsesRequest,
  ResponsesResponse,
  DecisionsRequest,
  ExtractionRequest,
  ExtractionResponse,
  DecisionsResponse,
  DecisionCreateRequest,
  OpenAIDecisionsRequest,
  OpenAIDecisionsResponse,
  SystemOneRequest,
  SystemOneResponse,
  VideoGenerationRequest,
  VideoGenerationResponse
} from "./oapi-gen/models/index.js";
import * as ops from "./oapi-gen/client/index.js";
import { PhaseoHttpError, Client, type RawResponse } from "./runtime/client.js";
import { createTransport, type RequestControls } from "./runtime/transport.js";
import { withApiKeyProvider, type ApiKeyProvider } from "./runtime/auth.js";
import { JobHandle } from "./jobHandle.js";
import { SDK_VERSION } from "./version.js";
import { openRealtimeSession, type RealtimeConnectOptions, type RealtimeSession, type RealtimeSessionInfo } from "./realtime.js";
import { paginateItems, paginatePages, type PageOptions } from "./pagination.js";
import {
  parseOutput,
  checkCapabilities,
  checkParameterSupport,
  toFile,
  toUploadFile,
  audioFormData,
  type OutputSchema,
  type UploadFileInput,
  type CapabilityRequirements,
  type ModelCapabilities,
  type ParameterSupportOptions,
  type ParameterSupportReport,
} from "./helpers.js";
export { JobHandle } from "./jobHandle.js";
export { SDK_VERSION } from "./version.js";
export {
  RealtimeSession,
  RealtimeSessionClosedError,
  connectRealtimeSession,
  realtimeFinalBill,
  type RealtimeConnectOptions,
  type RealtimeEndOptions,
  type RealtimeEvent,
  type RealtimeFinalBill,
  type RealtimeSessionConnectOptions,
  type RealtimeSessionEndedEvent,
  type RealtimeSessionInfo,
  type RealtimeSessionWarningEvent,
  type RealtimeWebSocket,
  type RealtimeWebSocketConstructor,
} from "./realtime.js";
export {
  connectLiveWebRTC,
  type LiveWebRTCConnectOptions,
  type LiveWebRTCConnection,
  type LiveWebRTCSessionInfo,
} from "./live-webrtc.js";
export { paginateItems, paginatePages, type Page, type PageFetcher, type PageOptions } from "./pagination.js";
export { PhaseoHttpError, type RawResponse } from "./runtime/client.js";
export type { ApiKeyProvider } from "./runtime/auth.js";
export { DEFAULT_WORKLOAD_AUDIENCE, githubActionsToken, vercelToken, type GitHubActionsTokenOptions, type VercelTokenOptions } from "./runtime/workloadTokens.js";
export { responseMetadata, requestTraceUrl, RequestTimeoutError, type RequestControls, type RequestEvent, type ResponseEvent, type RetryEvent, type ResponseMetadata } from "./runtime/transport.js";
import {
  TelemetryCapture,
  extractBatchMetadata,
  extractChatMetadata,
  extractGatewayMetadata,
  extractImageMetadata
  ,extractVideoMetadata
} from "./devtools/telemetry.js";
import type { DevToolsConfig } from "./devtools/core.js";
import type { KnownModelId as GeneratedKnownModelId } from "./modelIds.js";
import { verifyAsyncWebhookSignature as verifyWebhookSignatureValue } from "./webhooks.js";
import { createAndWaitForJob, waitForJob, type JobWaitOptions } from "./jobs.js";
export { JobFailedError, JobTimeoutError, JobCancelledError, type JobWaitOptions, type JobKind } from "./jobs.js";

export type KnownModelId = GeneratedKnownModelId;
export { parseOutput, outputText, collectStream, checkCapabilities, checkParameterSupport, batchResults, matchBatchResult, downloadTo, toFile, toUploadFile, StructuredOutputError, StreamResponseError } from "./helpers.js";
export type {
  OutputSchema,
  UploadFileInput,
  CapabilityRequirements,
  CapabilityCheck,
  BatchResult,
  ParameterSupport,
  ParameterSupportOptions,
  ParameterSupportReport,
  ParameterSupportStatus,
  ParameterRouteReference,
} from "./helpers.js";
export type ModelIdLiteral = KnownModelId;
export type PreflightReport = {
  ok: boolean;
  model: string;
  checkedParameters: Record<string, unknown>;
  lifecycle: { ok: boolean; info: ModelLifecycleInfo | null; reason?: string };
  parameterSupport: ParameterSupportReport;
};

const PREFLIGHT_STRUCTURAL_FIELDS = new Set([
  "model", "input", "messages", "prompt", "contents", "provider", "providers", "routing",
  "metadata", "session_id", "app", "webhook", "idempotency_key",
]);
/**
 * Model identifier in `provider/model` format (for example: `openai/gpt-5.4`).
 *
 * Model page URL pattern:
 * `https://phaseo.app/models/{provider/model}`
 */
// Allow new server-side models before a package release while preserving known-ID autocomplete.
export type ModelId = KnownModelId | (string & {});
export type OpenApiModelId = OapiModelId;

export type AppAttribution = {
  /** Stable identifier chosen by your application. */
  id?: string;
  /** Human-readable application name shown in usage logs. */
  name?: string;
  /** Optional page or deployment URL associated with the application. */
  url?: string;
  /** Up to three categories used to group the application in app analytics. */
  categories?: Array<"chat" | "developer-tools" | "research" | "productivity" | "education" | "commerce" | "media" | "finance" | "other">;
};

export type Options = RequestControls & {
  /**
   * A Phaseo API key, or a function returning the credential for each request, such as
   * `() => getVercelOidcToken({ audience: "https://api.phaseo.app" })` for a trusted workload.
   */
  apiKey?: string | ApiKeyProvider;
  baseUrl?: string;
  /** Select a Phaseo regional provider-routing endpoint. Cannot be combined with baseUrl. */
  region?: PhaseoRegion;
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
  devtools?: Partial<DevToolsConfig>;
  enableDeprecationWarnings?: boolean;
  warningsAsErrors?: boolean;
  /**
   * Look a model up (`GET /models`, once per model per client) before its first request, to refuse
   * models that are not active and warn about deprecated ones. Defaults to true. Set false to skip the
   * lookup and let the gateway answer for the model; `models.validate()` still looks it up on demand.
   */
  modelLifecycleChecks?: boolean;
  logger?: PhaseoLogger;
  headers?: Record<string, string>;
  /** Optional user-defined application attribution. Phaseo never sets this automatically. */
  app?: AppAttribution;
};

function appAttributionHeaders(app?: AppAttribution): Record<string, string> {
  if (!app) return {};
  return Object.fromEntries(
    [
      ["X-App-Id", app.id],
      ["X-App-Name", app.name],
      ["HTTP-Referer", app.url],
      ["X-App-Categories", app.categories?.join(",")],
    ].filter((entry): entry is [string, string] => typeof entry[1] === "string" && entry[1].trim().length > 0),
  );
}

export type PhaseoLogLevel = "info" | "warn" | "error";
export type PhaseoLogger = (level: PhaseoLogLevel, message: string, meta?: Record<string, unknown>) => void;
export type QueryParamValue = string | number | boolean | readonly (string | number | boolean)[];

export type ModelLifecycleInfo = {
  modelId: string;
  status: "active" | "deprecated" | "retired";
  sourceStatus: string | null;
  deprecationDate: string | null;
  retirementDate: string | null;
  replacementModelId: string | null;
  message: string | null;
};

type DataModelLike = DataModel & { id?: string | null };

type MessageContentPartInput = Record<string, unknown> | string;
export type VideoOutputAccess = "bytes" | "signed_url" | "both";
export type VideoInputReference = {
  type: "image" | "video" | "mask";
  role?: "first_frame" | "last_frame" | "reference" | "source" | "mask";
  reference_type?: "asset" | "style" | "character" | "location" | "generic" | string;
  url?: string;
  data?: string;
  mime_type?: string;
  asset_id?: string;
};

type AsyncWebhookDeliveryAttempt = Record<string, unknown>;
type AsyncWebhookDeliverySummary = Record<string, unknown>;
type AsyncWebhookPublicState = Record<string, unknown>;
type VideoBillingSummary = Record<string, unknown>;
export type GatewayStreamUsage = Record<string, unknown> & {
  prompt_tokens?: number;
  completion_tokens?: number;
  total_tokens?: number;
  reasoning_tokens?: number;
  reasoningTokens?: number;
  completion_tokens_details?: {
    reasoning_tokens?: number;
    [key: string]: unknown;
  };
  output_tokens_details?: {
    reasoning_tokens?: number;
    [key: string]: unknown;
  };
};

export type ChatStreamChunk = Record<string, unknown> & {
  choices?: Array<{
    delta?: {
      content?: string | null;
      [key: string]: unknown;
    };
    [key: string]: unknown;
  }>;
  text: string;
  usage?: GatewayStreamUsage | null;
  reasoningTokens?: number | null;
};
export type ResponseStreamChunk = Record<string, unknown> & {
  /** Text added by this event. Empty on `.done` and `response.completed` events, which repeat streamed text. */
  text: string;
  /** Full text carried by a `.done` event such as `response.output_text.done`. */
  fullText?: string;
  usage?: GatewayStreamUsage | null;
  reasoningTokens?: number | null;
};
export type MessageStreamChunk = Record<string, unknown> & {
  text: string;
  usage?: GatewayStreamUsage | null;
  reasoningTokens?: number | null;
};
export type ImageStreamChunk = Record<string, unknown>;

export type VideoCreateRequest = {
  model: ModelId;
  prompt: string;
  duration_seconds?: number;
  size?: string;
  resolution?: string;
  aspect_ratio?: string;
  seed?: number;
  sample_count?: number;
  negative_prompt?: string;
  generate_audio?: boolean;
  enhance_prompt?: boolean;
  compression_quality?: number | "optimized" | "lossless";
  person_generation?: string;
  resize_mode?: string;
  input_references?: VideoInputReference[];
  provider_params?: Record<string, unknown>;
  output?: { access?: VideoOutputAccess };
  webhook?: { endpoint_id: string; events?: string[] };
  provider?: Record<string, unknown>;
  debug?: Record<string, unknown>;
  beta?: Record<string, unknown>;
};

export type VideoStatusResponse = Omit<
  VideoGenerationResponse,
  "id" | "object" | "status" | "polling_url" | "webhook" | "billing" | "asset" | "outputs" | "progress_source"
> & {
  id: string;
  object: "video";
  status: "queued" | "processing" | "in_progress" | "completed" | "failed" | "cancelled" | "expired";
  lifecycle_status?: "pending" | "running" | "completed" | "failed" | "cancelled" | "expired";
  polling_url: string;
  cancel_url?: string | null;
  websocket_url?: string;
  poll_after_seconds?: number;
  provider?: string | null;
  model?: string | null;
  request_id?: string | null;
  session_id?: string | null;
  output_access?: "bytes" | "signed_url" | "both" | null;
  generation_id?: string | null;
  created_at?: string | number | null;
  started_at?: string | number | null;
  completed_at?: string | number | null;
  progress?: number | null;
  progress_source?: "provider" | "estimated" | "none" | null;
  seconds?: number | null;
  size?: string | null;
  audio?: boolean | null;
  content_url?: string;
  download_url?: string | null;
  expires_at?: number | null;
  asset?: {
    id: string;
    mime_type?: string | null;
    bytes?: number | null;
    sha256?: string | null;
    width?: number | null;
    height?: number | null;
    duration_seconds?: number | null;
  } | null;
  outputs?: Array<{
    index?: number;
    mime_type?: string | null;
    bytes_available?: boolean;
    content_url?: string;
    download_url?: string;
    expires_at?: number | null;
  }>;
  billing?: VideoBillingSummary;
  webhook?: AsyncWebhookPublicState;
  native_video_id?: string | null;
  next_webhook_retry_at?: string | null;
  last_webhook_progress?: number | null;
  last_webhook_progress_at?: string | null;
  last_webhook_dispatched_at?: string | null;
  usage?: Record<string, unknown>;
  error?: unknown;
};

export type AsyncJobKind = "batch" | "video";
export type AsyncJobWebSocketOptions = {
  intervalMs?: number;
  closeOnTerminal?: boolean;
};
export type BatchRequestRowsResponse = Awaited<ReturnType<typeof ops.listBatchRequests>>;
export type BatchTerminalStatus = "completed" | "failed" | "cancelled" | "expired";
export type BatchProviderSelector = string | NonNullable<BatchRequest["provider"]>;
export type BatchCreateRequest = Omit<BatchRequest, "provider"> & {
  provider?: BatchProviderSelector;
};
export type BatchWaitOptions = {
  intervalMs?: number;
  timeoutMs?: number;
  signal?: AbortSignal;
  terminalStatuses?: BatchTerminalStatus[];
  onPoll?: (batch: BatchResponse) => void | Promise<void>;
};
export type BatchRequestListOptions = {
  limit?: number;
  offset?: number;
  status?: string;
};
export type WebhookVerificationInput = {
  body: string | Uint8Array | ArrayBuffer;
  secret: string;
  signature: string | null | undefined;
  timestamp?: string | number | null;
  toleranceSeconds?: number;
};

type ChatMessageInput =
  | { role: "system"; content: string | MessageContentPartInput[]; name?: string }
  | { role: "user"; content: string | MessageContentPartInput[]; name?: string }
  | { role: "assistant"; content?: string | MessageContentPartInput[]; name?: string; tool_calls?: Array<Record<string, unknown>> }
  | { role: "tool"; content: string | MessageContentPartInput[]; name?: string; tool_call_id: string };

export type ChatCompletionsParams = Omit<ChatCompletionsRequest, "model" | "messages"> & {
  model: ModelId;
  messages: ChatMessageInput[];
};

const DEFAULT_BASE_URL = "https://api.phaseo.app/v1";
const REGIONAL_BASE_URLS = {
  global: DEFAULT_BASE_URL,
  eu: "https://eu.api.phaseo.app/v1",
  us: "https://us.api.phaseo.app/v1",
} as const;

export type PhaseoRegion = keyof typeof REGIONAL_BASE_URLS;

function resolveBaseUrl(options: Pick<Options, "baseUrl" | "region">): string {
  if (options.baseUrl !== undefined && options.region !== undefined) {
    throw new Error("baseUrl and region cannot be used together");
  }
  return options.baseUrl ?? REGIONAL_BASE_URLS[options.region ?? "global"];
}

function trimTrailingSlashes(value: string): string {
  let end = value.length;
  while (end > 0 && value.charCodeAt(end - 1) === 47) {
    end -= 1;
  }
  return end === value.length ? value : value.slice(0, end);
}

export type {
  AudioSpeechRequest,
  AudioTranscriptionRequest,
  AudioTranscriptionResponse,
  AudioTranslationRequest,
  AudioTranslationResponse,
  AsyncWebhookDeliveryAttempt,
  AsyncWebhookDeliverySummary,
  AsyncWebhookPublicState,
  BatchBillingSummary,
  BatchRequest,
  BatchResponse,
  ChatCompletionsRequest,
  ChatCompletionsResponse,
  ChatMessage,
  DataModel,
  FileObject,
  FileListResponse,
  ImagesEditRequest,
  ImagesEditResponse,
  ImagesGenerationRequest,
  ImagesGenerationResponse,
  ModerationsRequest,
  ModerationsResponse,
  ThreeDGenerationRequest,
  ThreeDJob,
  ThreeDContent,
  MusicGenerateRequest,
  MusicGenerateResponse,
  ModelEndpointsResponse,
  OcrRequest,
  OcrResponse,
  ParseRequest,
  ParseResponse,
  RerankRequest,
  RerankResponse,
  ResponsesRequest,
  ResponsesResponse,
  DecisionsRequest,
  DecisionsResponse,
  SystemOneRequest,
  SystemOneResponse,
  VideoBillingSummary,
  DecisionCreateRequest,
  OpenAIDecisionsRequest,
  OpenAIDecisionsResponse,
  VideoGenerationRequest,
  VideoGenerationResponse
};

export type { ExtractionRequest, ExtractionResponse };

export type ModelListResponse = Awaited<ReturnType<typeof ops.listModels>>;
export type DecisionResponseFor<Request extends DecisionCreateRequest> =
  Request extends OpenAIDecisionsRequest ? OpenAIDecisionsResponse : DecisionsResponse;
export type BatchListResponse = Awaited<ReturnType<typeof ops.listBatches>>;
export type BatchModelsResponse = Awaited<ReturnType<typeof ops.listBatchModels>>;
export type VideoListResponse = {
  object: "list";
  data: VideoStatusResponse[];
  first_id?: string | null;
  last_id?: string | null;
  has_more?: boolean;
};
export type Healthz200Response = {
  status: string;
};
export { ops as operations };
export { ModelIds, MODEL_IDS, MODEL_ID_SET } from "./modelIds.js";
export {
  computeAsyncWebhookSignature,
  verifyAsyncWebhookSignature,
  type AsyncWebhookHeaders,
  type VerifyAsyncWebhookSignatureOptions
} from "./webhooks.js";
export type PhaseoOptions = Options;
export type PhaseoRequestOptions = { signal?: AbortSignal };
export class Phaseo {
  private readonly client: Client;
  private readonly basePath: string;
  private readonly headers: Record<string, string>;
  private telemetry: TelemetryCapture;
  private readonly fetchImpl: typeof fetch;
  private readonly enableDeprecationWarnings: boolean;
  private readonly warningsAsErrors: boolean;
  private readonly modelLifecycleChecks: boolean;
  private readonly logger?: PhaseoLogger;
  private readonly warnedModels = new Set<string>();
  // Holds the lookup itself, so concurrent first requests for a model share one GET /models.
  private readonly modelLifecycleCache = new Map<string, Promise<ModelLifecycleInfo | null>>();

  readonly responses = {
    parse: async <T>(req: ResponsesRequest, schema: OutputSchema<T>): Promise<T> => {
      if (req.stream) throw new Error("parse requires a completed response; use streamResponses for streaming");
      return parseOutput(await this.generateResponse(req), schema);
    },
    create: async (req: ResponsesRequest, options: PhaseoRequestOptions = {}): Promise<ResponsesResponse | AsyncGenerator<ResponseStreamChunk>> => {
      if ((req as { stream?: boolean }).stream) {
        return this.streamResponses(req, options);
      }
      return this.generateResponse(req);
    },
  };

  readonly chat = {
    completions: {
      create: async (req: ChatCompletionsParams): Promise<ChatCompletionsResponse | AsyncGenerator<ChatStreamChunk>> => {
        if ((req as { stream?: boolean }).stream) {
          return this.streamChat(req);
        }
        return this.generateText(req);
      }
    }
  };

  readonly messages = {
    create: async (req: AnthropicMessagesRequest): Promise<AnthropicMessagesResponse | AsyncGenerator<MessageStreamChunk>> => {
      if ((req as { stream?: boolean }).stream) {
        return this.streamMessages(req);
      }
      return this.generateMessage(req);
    }
  };

  readonly models = {
    list: async (params: Record<string, unknown> = {}): Promise<ModelListResponse> => this.getModels(params),
    capabilities: async (modelId: string, params: Record<string, unknown> = {}): Promise<ModelEndpointsResponse> =>
      this.getModelEndpointCapabilities(modelId, params),
    checkParameters: async (
      modelId: string,
      parameterValues: Record<string, unknown>,
      options: ParameterSupportOptions = {},
    ): Promise<ParameterSupportReport> => this.checkModelParameters(modelId, parameterValues, options),
    preflight: async (request: Record<string, unknown>, options: ParameterSupportOptions = {}): Promise<PreflightReport> =>
      this.preflightRequest(request, options),
    getDeprecationInfo: async (modelId: string): Promise<ModelLifecycleInfo | null> =>
      this.getModelDeprecationInfo(modelId),
    validate: async (modelId: string): Promise<{ ok: boolean; info: ModelLifecycleInfo | null; reason?: string }> =>
      this.validateModel(modelId),
  };

  readonly batches = {
    start: async (req: BatchCreateRequest) => { const job = await this.createBatch(req); return this.batchHandle(job.id, job); },
    resume: (id: string) => this.batchHandle(id),
    create: async (req: BatchCreateRequest): Promise<BatchResponse> => this.createBatch(req),
    createAndWait: (req: BatchCreateRequest, options: JobWaitOptions<BatchResponse> = {}) =>
      this.createBatchAndWait(req, options),
    list: async (params: Record<string, unknown> = {}): Promise<BatchListResponse> => this.listBatches(params),
    pages: (params: Record<string, unknown> & PageOptions = {}) => paginatePages<BatchResponse, BatchListResponse>(
      ({ limit, offset }) => this.listBatches({ ...params, limit, offset }),
      params,
    ),
    all: (params: Record<string, unknown> & PageOptions = {}) => paginateItems<BatchResponse, BatchListResponse>(
      ({ limit, offset }) => this.listBatches({ ...params, limit, offset }),
      params,
    ),
    get: async (batchId: string): Promise<BatchResponse> => this.getBatch(batchId),
    streamResults: (batchId: string, options: { signal?: AbortSignal } = {}): Promise<ReadableStream<Uint8Array>> =>
      this.streamBatchResults(batchId, options),
    cancel: async (batchId: string): Promise<BatchResponse> => this.cancelBatch(batchId),
    listRequests: async (batchId: string, options: BatchRequestListOptions = {}): Promise<BatchRequestRowsResponse> =>
      this.listBatchRequests(batchId, options),
    wait: async (batchId: string, options: BatchWaitOptions = {}): Promise<BatchResponse> =>
      this.waitForBatch(batchId, options),
    listModels: async (params: Record<string, unknown> = {}): Promise<BatchModelsResponse> =>
      this.listBatchModels(params),
    websocketUrl: (batchId: string, options: AsyncJobWebSocketOptions = {}): string =>
      this.getAsyncJobWebSocketUrl("batch", batchId, options),
  };

  readonly webhooks = {
    verifySignature: async (input: WebhookVerificationInput): Promise<boolean> =>
      Phaseo.verifyWebhookSignature(input),
  };

  readonly videos = {
    start: async (req: VideoCreateRequest) => { const job = await this.generateVideo(req); return this.videoHandle(job.id, job); },
    resume: (id: string) => this.videoHandle(id),
    streamContent: (id: string) => this.streamContent(`/videos/${encodeURIComponent(id)}/content`),
    create: async (req: VideoCreateRequest): Promise<VideoStatusResponse> => this.generateVideo(req),
    list: async (params: Record<string, unknown> = {}): Promise<VideoListResponse> => this.listVideos(params as Record<string, QueryParamValue>),
    pages: (params: Record<string, unknown> & PageOptions = {}) => paginatePages<VideoStatusResponse, VideoListResponse>(
      ({ limit, offset }) => this.listVideos({ ...params, limit, offset } as Record<string, QueryParamValue>),
      params,
    ),
    all: (params: Record<string, unknown> & PageOptions = {}) => paginateItems<VideoStatusResponse, VideoListResponse>(
      ({ limit, offset }) => this.listVideos({ ...params, limit, offset } as Record<string, QueryParamValue>),
      params,
    ),
    generateAndWait: (req: VideoCreateRequest, options: JobWaitOptions<VideoStatusResponse> = {}) =>
      this.generateVideoAndWait(req, options),
    wait: (videoId: string, options: JobWaitOptions<VideoStatusResponse> = {}) => this.waitForVideo(videoId, options),
    get: async (videoId: string): Promise<VideoStatusResponse> => this.getVideo(videoId),
    content: async (videoId: string): Promise<Uint8Array> => this.getVideoContent(videoId),
    downloadUrl: async (
      videoId: string,
      body?: { ttl_seconds?: number; disposition?: "attachment" | "inline"; index?: number },
    ): Promise<{ download_url: string; expires_at: number }> => this.getVideoDownloadUrl(videoId, body),
    cancel: async (videoId: string): Promise<VideoStatusResponse> => this.cancelVideo(videoId),
    delete: async (videoId: string): Promise<{ id: string; object: "video"; deleted: boolean }> =>
      this.deleteVideo(videoId),
    websocketUrl: (videoId: string, options: AsyncJobWebSocketOptions = {}): string =>
      this.getAsyncJobWebSocketUrl("video", videoId, options),
  };

  readonly threeD = {
    create: (req: ThreeDGenerationRequest) => this.generateThreeD(req),
    get: (id: string) => this.getThreeDJob(id),
    content: (id: string) => this.getThreeDContent(id),
    wait: (id: string, options?: JobWaitOptions<ThreeDJob>) => this.waitForThreeD(id, options),
    generateAndWait: (req: ThreeDGenerationRequest, options?: JobWaitOptions<ThreeDJob>) =>
      this.generateThreeDAndWait(req, options),
    start: async (req: ThreeDGenerationRequest) => {
      const job = await this.generateThreeD(req);
      return this.threeDHandle(job.id, job);
    },
    resume: (id: string) => this.threeDHandle(id),
  };

  readonly music = {
    start: async (req: MusicGenerateRequest) => { const job = await this.generateMusic(req); return this.musicHandle(job.id, job); },
    resume: (id: string) => this.musicHandle(id),
    create: async (req: MusicGenerateRequest): Promise<MusicGenerateResponse> => this.generateMusic(req),
    generateAndWait: (req: MusicGenerateRequest, options: JobWaitOptions<MusicGenerateResponse> = {}) =>
      this.generateMusicAndWait(req, options),
    wait: (musicId: string, options: JobWaitOptions<MusicGenerateResponse> = {}) => this.waitForMusic(musicId, options),
    get: async (musicId: string): Promise<MusicGenerateResponse> => this.getMusicGeneration(musicId),
  };

  readonly ocr = {
    create: async (req: OcrRequest): Promise<OcrResponse> => this.createOcr(req),
  };

  readonly parse = {
    create: async (req: ParseRequest): Promise<ParseResponse> => this.createParse(req),
  };

  readonly rerank = {
    create: async (req: RerankRequest): Promise<RerankResponse> => this.createRerank(req),
  };

  readonly decisions = {
    create: async (req: OpenAIDecisionsRequest): Promise<OpenAIDecisionsResponse> => this.makeDecision(req),
    make: async <Request extends DecisionCreateRequest>(req: Request): Promise<DecisionResponseFor<Request>> => this.makeDecision(req),
  };

  readonly extractions = {
    create: (req: ExtractionRequest): Promise<ExtractionResponse> => this.createExtraction(req),
  };

  createExtraction(req: ExtractionRequest): Promise<ExtractionResponse> {
    return this.withLifecycleGuard(req, () => this.telemetry.wrap(
      "extraction.extract", () => ops.createExtraction(this.client, { body: req }),
      () => req, extractGatewayMetadata,
    ));
  }

  readonly providers = {
    list: async (params: Record<string, unknown> = {}): Promise<unknown> => this.listProviders(params),
    derankStatus: async (
      providerId: string,
      params: Record<string, string | number | boolean> = {},
    ): Promise<unknown> => this.getProviderDerankStatus(providerId, params),
  };

  /** Realtime voice sessions (beta): create a session and talk to it over the relay WebSocket. */
  readonly realtime = {
    /**
     * Server only: creates a session and returns it with its single-session `client_secret`, without opening the socket.
     * Hand the result to a browser, which joins with `connectRealtimeSession(info)` and never sees your API key.
     */
    createSession: (options: Omit<RealtimeConnectOptions, "webSocket" | "connectTimeoutMs">): Promise<RealtimeSessionInfo> =>
      ops.createRealtimeSession(this.client, { body: options }),
    /** Server only (it sends your API key): creates the session and opens the relay socket; resolves once the relay sends `relay.connected`. */
    connect: async (options: RealtimeConnectOptions): Promise<RealtimeSession> => {
      const { webSocket, connectTimeoutMs, ...body } = options;
      const info: RealtimeSessionInfo = await ops.createRealtimeSession(this.client, { body });
      return openRealtimeSession(this.basePath, info, { webSocket, connectTimeoutMs });
    },
  };

  readonly asyncJobs = {
    websocketUrl: (kind: AsyncJobKind, jobId: string, options: AsyncJobWebSocketOptions = {}): string =>
      this.getAsyncJobWebSocketUrl(kind, jobId, options),
  };

  constructor(private readonly opts: Options = {}) {
    const apiKey = resolveApiKey(opts.apiKey);
    // A credential function sets Authorization on every request instead of once here.
    const fetchImpl = typeof apiKey === "function" ? withApiKeyProvider(opts.fetchImpl ?? globalThis.fetch, apiKey) : opts.fetchImpl;
    this.basePath = trimTrailingSlashes(resolveBaseUrl(opts));
    this.headers = {
      ...(typeof apiKey === "string" ? { Authorization: `Bearer ${apiKey}` } : {}),
      "X-Phaseo-Client": "phaseo-typescript",
      "X-Phaseo-Client-Version": SDK_VERSION,
      ...appAttributionHeaders(opts.app),
      ...(opts.headers ?? {}),
    };
    this.client = new Client({
      baseUrl: this.basePath,
      headers: this.headers,
      timeoutMs: opts.timeoutMs,
      signal: opts.signal,
      maxRetries: opts.maxRetries,
      onRequest: opts.onRequest,
      onResponse: opts.onResponse,
      onRetry: opts.onRetry,
      fetchImpl
    });
    this.fetchImpl = createTransport(fetchImpl ?? fetch, opts);
    this.enableDeprecationWarnings = opts.enableDeprecationWarnings ?? true;
    this.warningsAsErrors = opts.warningsAsErrors ?? false;
    this.modelLifecycleChecks = opts.modelLifecycleChecks ?? true;
    this.logger = opts.logger;

    this.telemetry = new TelemetryCapture(opts.devtools, SDK_VERSION);

  }

  rawClient(): Client {
    return this.client;
  }

  /** Immutable request-scoped client; works with every resource, stream and media method. */
  withOptions(options: RequestControls & { headers?: Record<string, string> }): Phaseo {
    const signal = this.opts.signal && options.signal ? AbortSignal.any([this.opts.signal, options.signal]) : options.signal ?? this.opts.signal;
    // Scoped clients belong to the same capture session; constructing another
    // enabled capture would register timers and process listeners on every poll.
    const scoped = new Phaseo({ ...this.opts, ...options, signal, headers: { ...this.opts.headers, ...options.headers }, devtools: { enabled: false } });
    scoped.telemetry = this.telemetry;
    return scoped;
  }

  private videoHandle(id: string, initial?: VideoStatusResponse): JobHandle<VideoStatusResponse> {
    return new JobHandle("video", id, (signal, timeoutMs) => this.withOptions({ signal, timeoutMs: Math.min(timeoutMs ?? Infinity, this.opts.timeoutMs ?? 60_000) }).getVideo(id),
      options => this.waitForVideo(id, options), initial, () => this.cancelVideo(id));
  }
  private musicHandle(id: string, initial?: MusicGenerateResponse): JobHandle<MusicGenerateResponse> {
    return new JobHandle("music", id, (signal, timeoutMs) => this.withOptions({ signal, timeoutMs: Math.min(timeoutMs ?? Infinity, this.opts.timeoutMs ?? 60_000) }).getMusicGeneration(id),
      options => this.waitForMusic(id, options), initial);
  }
  private batchHandle(id: string, initial?: BatchResponse): JobHandle<BatchResponse> {
    return new JobHandle("batch", id, (signal, timeoutMs) => this.withOptions({ signal, timeoutMs: Math.min(timeoutMs ?? Infinity, this.opts.timeoutMs ?? 60_000) }).getBatch(id),
      options => this.waitForBatch(id, options), initial, () => this.cancelBatch(id));
  }

  async streamContent(path: string): Promise<ReadableStream<Uint8Array>> {
    if (!path.startsWith("/") || path.startsWith("//") || path.includes("://")) throw new Error("Expected a relative API path");
    const response = await this.fetchImpl(`${this.basePath}${path}`, { headers: this.headers });
    if (!response.ok) throw createHttpError(response, await response.text());
    if (!response.body) throw new Error("Response has no content");
    return response.body;
  }

  async checkModelCapabilities(modelId: string, requirements: CapabilityRequirements) {
    const payload = await this.getModels({ model_id: modelId, limit: 1 });
    const model = (payload as { models?: ModelCapabilities[] }).models?.find(item => (item.id ?? item.model_id) === modelId);
    return model ? checkCapabilities(model, requirements) : { ok: false, issues: [`Model ${modelId} was not found in the catalogue`] };
  }

  async getModelEndpointCapabilities(
    modelId: string,
    params: Record<string, unknown> = {},
  ): Promise<ModelEndpointsResponse> {
    const parts = modelId.split("/");
    if (parts.length !== 2 || !parts[0] || !parts[1]) {
      throw new Error("modelId must use author/slug format");
    }
    const [author, slug] = parts;
    return this.telemetry.wrap(
      "models.capabilities",
      () => ops.listModelEndpoints(this.client, {
        path: { author, slug },
        query: params as any,
      }),
      () => ({ model: modelId, ...params }),
    );
  }

  async checkModelParameters(
    modelId: string,
    parameterValues: Record<string, unknown>,
    options: ParameterSupportOptions = {},
  ): Promise<ParameterSupportReport> {
    const capabilities = await this.getModelEndpointCapabilities(modelId);
    return checkParameterSupport(capabilities, parameterValues, options);
  }

  async preflightRequest(request: Record<string, unknown>, options: ParameterSupportOptions = {}): Promise<PreflightReport> {
    const model = typeof request.model === "string" ? request.model.trim() : "";
    if (!model) throw new TypeError("preflight requires request.model");
    const checkedParameters = Object.fromEntries(
      Object.entries(request).filter(([name, value]) => value !== undefined && !PREFLIGHT_STRUCTURAL_FIELDS.has(name)),
    );
    const [lifecycle, parameterSupport] = await Promise.all([
      this.validateModel(model),
      this.checkModelParameters(model, checkedParameters, options),
    ]);
    return { ok: lifecycle.ok && parameterSupport.ok, model, checkedParameters, lifecycle, parameterSupport };
  }

  async request(method: string, path: string, options: RequestControls & {
    query?: Record<string, QueryParamValue>;
    headers?: Record<string, string>;
    body?: unknown;
  } = {}): Promise<unknown> {
    return (await this.requestWithResponse(method, path, options)).data ?? null;
  }

  async requestWithResponse(method: string, path: string, options: RequestControls & {
    query?: Record<string, QueryParamValue>;
    headers?: Record<string, string>;
    body?: unknown;
  } = {}): Promise<RawResponse<unknown>> {
    const normalizedPath = `/${path.replace(/^\/+/, "")}`;
    return this.client.requestWithResponse({
      method,
      path: normalizedPath,
      query: options.query as Record<string, string | number | boolean | Array<string | number | boolean>> | undefined,
      headers: options.headers,
      body: options.body,
      signal: options.signal,
      timeoutMs: options.timeoutMs,
      maxRetries: options.maxRetries,
      idempotencyKey: options.idempotencyKey,
      onRequest: options.onRequest,
      onResponse: options.onResponse,
      onRetry: options.onRetry,
    });
  }

  getAsyncJobWebSocketUrl(kind: AsyncJobKind, jobId: string, options: AsyncJobWebSocketOptions = {}): string {
    const normalizedId = String(jobId ?? "").trim();
    if (!normalizedId) {
      throw new Error("jobId is required");
    }

    const url = new URL(`async/${encodeURIComponent(kind)}/${encodeURIComponent(normalizedId)}/ws`, `${this.basePath}/`);
    if (options.intervalMs !== undefined) {
      url.searchParams.set("interval_ms", String(options.intervalMs));
    }
    if (options.closeOnTerminal !== undefined) {
      url.searchParams.set("close_on_terminal", String(options.closeOnTerminal));
    }
    url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
    return url.toString();
  }

  async getModelDeprecationInfo(modelId: string): Promise<ModelLifecycleInfo | null> {
    if (!modelId || !modelId.trim()) return null;
    return this.resolveModelLifecycle(modelId.trim());
  }

  async validateModel(modelId: string): Promise<{ ok: boolean; info: ModelLifecycleInfo | null; reason?: string }> {
    const info = await this.getModelDeprecationInfo(modelId);
    if (!info) return { ok: true, info: null };
    if (!isModelRequestableForInference(info)) {
      return { ok: false, info, reason: buildInactiveModelRequestMessage(info) };
    }
    return { ok: true, info };
  }

  private async withLifecycleGuard<T>(payload: unknown, fn: () => Promise<T>): Promise<T> {
    await this.maybeWarnForPayload(payload);
    return fn();
  }

  private async maybeWarnForPayload(payload: unknown): Promise<void> {
    if (!this.modelLifecycleChecks) return;
    const modelId = extractModelIdFromPayload(payload);
    if (!modelId) return;
    await this.ensureModelRequestable(modelId);
    await this.maybeWarnForModel(modelId);
  }

  private async ensureModelRequestable(modelId: string): Promise<void> {
    const normalizedModelId = modelId.trim();
    if (!normalizedModelId) return;
    const lifecycle = await this.resolveModelLifecycle(normalizedModelId);
    if (!lifecycle) return;
    if (isModelRequestableForInference(lifecycle)) return;
    throw new Error(buildInactiveModelRequestMessage(lifecycle));
  }

  private async maybeWarnForModel(modelId: string): Promise<void> {
    if (!this.enableDeprecationWarnings) return;
    const normalizedModelId = modelId.trim();
    if (!normalizedModelId) return;
    const lifecycle = await this.resolveModelLifecycle(normalizedModelId);
    if (!lifecycle || lifecycle.status === "active") return;

    const message =
      lifecycle.message ??
      buildLifecycleMessage(lifecycle.status, lifecycle.modelId, lifecycle.deprecationDate, lifecycle.retirementDate, lifecycle.replacementModelId);

    if (this.warningsAsErrors) {
      throw new Error(message);
    }

    if (this.warnedModels.has(normalizedModelId)) return;
    this.warnedModels.add(normalizedModelId);
    if (this.logger) {
      this.logger("warn", message, lifecycle);
      return;
    }
    console.warn(message);
  }

  private async resolveModelLifecycle(modelId: string): Promise<ModelLifecycleInfo | null> {
    const normalizedModelId = modelId.trim();
    if (!normalizedModelId) return null;
    let lookup = this.modelLifecycleCache.get(normalizedModelId);
    if (!lookup) {
      lookup = this.lookUpModelLifecycle(normalizedModelId);
      this.modelLifecycleCache.set(normalizedModelId, lookup);
    }
    return lookup;
  }

  private async lookUpModelLifecycle(normalizedModelId: string): Promise<ModelLifecycleInfo | null> {
    try {
      const payload = await this.request("GET", "/models", {
        query: { model_id: normalizedModelId, limit: 1 },
      });
      const models = Array.isArray((payload as { models?: unknown }).models)
        ? ((payload as { models: DataModelLike[] }).models ?? [])
        : [];
      const model = models.find((entry) => {
        const candidateId = asTrimmedString(entry?.model_id) ?? asTrimmedString(entry?.id);
        return candidateId === normalizedModelId;
      });
      if (!model) return null;
      return toModelLifecycleInfo(model, normalizedModelId);
    } catch {
      return null;
    }
  }

  async generateText(req: ChatCompletionsParams): Promise<ChatCompletionsResponse> {
    const payload = { ...req, stream: false, messages: snapshotMessages(req.messages) };
    return this.withLifecycleGuard(
      payload,
      () => this.telemetry.wrap(
        "chat.completions",
        () => ops.createChatCompletion(this.client, { body: payload }),
        () => payload,
        extractChatMetadata
      )
    );
  }

  async *streamText(req: ChatCompletionsParams): AsyncGenerator<string> {
    const payload = { ...req, stream: true, messages: snapshotMessages(req.messages) };
    await this.maybeWarnForPayload(payload);
    const body = JSON.stringify(payload);

    const generator = async function* (this: Phaseo) {
      const res = await this.fetchImpl(`${this.basePath}/chat/completions`, {
        method: "POST",
        headers: { ...this.headers, "Content-Type": "application/json" },
        body
      });
      if (!res.ok || !res.body) {
        const text = await res.text();
        throw createStreamHttpError(res, text);
      }
      for await (const line of readSseLines(res)) {
        yield line;
      }
    }.bind(this);

    yield* this.telemetry.wrapStream(
      "chat.completions",
      generator(),
      () => payload
    );
  }

  async *streamChat(req: ChatCompletionsParams): AsyncGenerator<ChatStreamChunk> {
    for await (const line of this.streamText(req)) {
      const chunk = parseChatStreamLine(line);
      if (!chunk) continue;
      yield chunk;
    }
  }

  generateMessage(req: AnthropicMessagesRequest): Promise<AnthropicMessagesResponse> {
    const payload = { ...req, stream: false };
    return this.withLifecycleGuard(
      payload,
      () => this.telemetry.wrap(
        "messages",
        () => ops.createAnthropicMessage(this.client, { body: payload }),
        () => payload,
        extractChatMetadata
      )
    );
  }

  async *streamMessages(req: AnthropicMessagesRequest): AsyncGenerator<MessageStreamChunk> {
    const payload = { ...req, stream: true };
    await this.maybeWarnForPayload(payload);

    const generator = async function* (this: Phaseo) {
      const res = await this.fetchImpl(`${this.basePath}/messages`, {
        method: "POST",
        headers: { ...this.headers, "Content-Type": "application/json" },
        body: JSON.stringify(payload)
      });
      if (!res.ok || !res.body) {
        const text = await res.text();
        throw createStreamHttpError(res, text);
      }
      for await (const line of readSseLines(res)) {
        const chunk = parseMessageStreamLine(line);
        if (chunk) yield chunk;
      }
    }.bind(this);

    yield* this.telemetry.wrapStream(
      "messages",
      generator(),
      () => payload
    );
  }

  generateImage(req: ImagesGenerationRequest): Promise<ImagesGenerationResponse> {
    return this.withLifecycleGuard(
      req,
      () => this.telemetry.wrap(
        "images.generations",
        () => ops.createImage(this.client, { body: req }),
        () => req,
        extractImageMetadata
      )
    );
  }

  async *streamImage(req: ImagesGenerationRequest): AsyncGenerator<ImageStreamChunk> {
    const payload = { ...req, stream: true };
    await this.maybeWarnForPayload(payload);

    const generator = async function* (this: Phaseo) {
      const res = await this.fetchImpl(`${this.basePath}/images/generations`, {
        method: "POST",
        headers: { ...this.headers, "Content-Type": "application/json", Accept: "text/event-stream" },
        body: JSON.stringify(payload)
      });
      if (!res.ok || !res.body) {
        const text = await res.text();
        throw createStreamHttpError(res, text);
      }
      for await (const line of readSseLines(res)) {
        const chunk = parseImageStreamLine(line);
        if (chunk) yield chunk;
      }
    }.bind(this);

    yield* this.telemetry.wrapStream("images.generations", generator(), () => payload);
  }

  async generateImageEdit(req: ImagesEditRequest): Promise<ImagesEditResponse> {
    await this.maybeWarnForPayload(req);
    return this.telemetry.wrap(
      "images.edits",
      async () => {
        const form = new FormData();
        appendMultipartFields(form, req);
        const res = await this.fetchImpl(`${this.basePath}/images/edits`, {
          method: "POST",
          headers: this.headers,
          body: form
        });
        if (!res.ok) {
          const text = await res.text();
          throw createHttpError(res, text);
        }
        return (await res.json()) as ImagesEditResponse;
      },
      () => ({ ...req, image: req.image ? "[File]" : undefined }),
      extractImageMetadata
    );
  }

  async *streamImageEdit(req: ImagesEditRequest): AsyncGenerator<ImageStreamChunk> {
    const payload = { ...req, stream: true };
    await this.maybeWarnForPayload(payload);

    const generator = async function* (this: Phaseo) {
      const form = new FormData();
      appendMultipartFields(form, payload);
      const res = await this.fetchImpl(`${this.basePath}/images/edits`, {
        method: "POST",
        headers: { ...this.headers, Accept: "text/event-stream" },
        body: form
      });
      if (!res.ok || !res.body) {
        const text = await res.text();
        throw createStreamHttpError(res, text);
      }
      for await (const line of readSseLines(res)) {
        const chunk = parseImageStreamLine(line);
        if (chunk) yield chunk;
      }
    }.bind(this);

    yield* this.telemetry.wrapStream(
      "images.edits",
      generator(),
      () => ({ ...payload, image: payload.image ? "[File]" : undefined })
    );
  }

  generateModeration(req: ModerationsRequest): Promise<ModerationsResponse> {
    return this.withLifecycleGuard(
      req,
      () => this.telemetry.wrap(
        "moderations",
        () => ops.createModeration(this.client, { body: req }),
        () => req
      )
    );
  }

  generateVideo(req: VideoCreateRequest): Promise<VideoStatusResponse> {
    return this.withLifecycleGuard(
      req,
      () => this.telemetry.wrap(
        "video.generations",
        () => ops.createVideo(this.client, { body: req as unknown as VideoGenerationRequest }) as Promise<VideoStatusResponse>,
        () => req,
        extractVideoMetadata
      )
    );
  }

  private threeDHandle(id: string, initial?: ThreeDJob): JobHandle<ThreeDJob> {
    return new JobHandle("3d", id, (signal, timeoutMs) =>
      this.withOptions({ signal, timeoutMs: Math.min(timeoutMs ?? Infinity, this.opts.timeoutMs ?? 60_000) }).getThreeDJob(id),
      options => this.waitForThreeD(id, options), initial);
  }

  generateThreeD(req: ThreeDGenerationRequest): Promise<ThreeDJob> {
    return this.withLifecycleGuard(req, () => this.telemetry.wrap("3d.generate",
      () => ops.createThreeD(this.client, { body: req }), () => ({ model: req.model }), extractGatewayMetadata));
  }

  getThreeDJob(id: string): Promise<ThreeDJob> {
    return ops.getThreeDJob(this.client, { path: { job_id: id } });
  }

  getThreeDContent(id: string): Promise<ThreeDContent> {
    return ops.getThreeDContent(this.client, { path: { job_id: id } });
  }

  waitForThreeD(id: string, options: JobWaitOptions<ThreeDJob> = {}) {
    return waitForJob("3d", id, (jobId, signal) => this.withOptions({ signal }).getThreeDJob(jobId), options);
  }

  generateThreeDAndWait(req: ThreeDGenerationRequest, options: JobWaitOptions<ThreeDJob> = {}) {
    return createAndWaitForJob("3d", () => this.generateThreeD(req),
      (id, signal) => this.withOptions({ signal }).getThreeDJob(id), options);
  }

  generateMusic(req: MusicGenerateRequest): Promise<MusicGenerateResponse> {
    return this.withLifecycleGuard(
      req,
      () => this.telemetry.wrap(
        "music.generations",
        () => ops.generateMusic(this.client, { body: req }),
        () => req,
        extractGatewayMetadata
      )
    );
  }

  getMusicGeneration(musicId: string): Promise<MusicGenerateResponse> {
    return this.telemetry.wrap(
      "music.retrieve",
      () => ops.getMusicGeneration(this.client, { path: { music_id: musicId } as any }) as Promise<MusicGenerateResponse>,
      () => ({ music_id: musicId }),
      extractGatewayMetadata
    );
  }

  listVideos(params: Record<string, QueryParamValue> = {}): Promise<VideoListResponse> {
    return this.telemetry.wrap(
      "video.list",
      () => ops.listVideos(this.client, { query: params as any }) as Promise<VideoListResponse>,
      () => params,
    );
  }

  getVideo(videoId: string): Promise<VideoStatusResponse> {
    return this.telemetry.wrap(
      "video.retrieve",
      () => this.request("GET", `/videos/${encodeURIComponent(videoId)}`) as Promise<VideoStatusResponse>,
      () => ({ video_id: videoId }),
      extractVideoMetadata
    );
  }

  async getVideoContent(videoId: string): Promise<Uint8Array> {
    const url = new URL(`videos/${encodeURIComponent(videoId)}/content`, `${this.basePath}/`);
    const res = await this.fetchImpl(url.toString(), {
      method: "GET",
      headers: this.headers,
    });
    if (!res.ok) {
      const text = await res.text();
      throw createHttpError(res, text);
    }
    return new Uint8Array(await res.arrayBuffer());
  }

  cancelVideo(videoId: string): Promise<VideoStatusResponse> {
    return this.telemetry.wrap(
      "video.cancel",
      () => this.request("POST", `/videos/${encodeURIComponent(videoId)}/cancel`) as Promise<VideoStatusResponse>,
      () => ({ video_id: videoId }),
      extractVideoMetadata
    );
  }

  getVideoDownloadUrl(
    videoId: string,
    body?: { ttl_seconds?: number; disposition?: "attachment" | "inline"; index?: number },
  ): Promise<{ download_url: string; expires_at: number }> {
    return this.request("POST", `/videos/${encodeURIComponent(videoId)}/download_url`, { body: body ?? {} }) as Promise<{ download_url: string; expires_at: number }>;
  }

  deleteVideo(videoId: string): Promise<{ id: string; object: "video"; deleted: boolean }> {
    return this.request("DELETE", `/videos/${encodeURIComponent(videoId)}`) as Promise<{ id: string; object: "video"; deleted: boolean }>;
  }

  generateEmbedding(body: Record<string, unknown>): Promise<unknown> {
    return this.withLifecycleGuard(
      body,
      () => this.telemetry.wrap(
        "embeddings",
        () => ops.createEmbedding(this.client, { body: body as any }),
        () => body
      )
    );
  }

  createOcr(req: OcrRequest): Promise<OcrResponse> {
    return this.withLifecycleGuard(
      req,
      () => this.telemetry.wrap(
        "ocr",
        () => ops.createOcr(this.client, { body: req }),
        () => req,
        extractGatewayMetadata
      )
    );
  }

  createParse(req: ParseRequest): Promise<ParseResponse> {
    return this.withLifecycleGuard(
      req,
      () => this.telemetry.wrap(
        "parse",
        () => ops.createParse(this.client, { body: req }),
        () => req,
        extractGatewayMetadata
      )
    );
  }

  createRerank(req: RerankRequest): Promise<RerankResponse> {
    return this.withLifecycleGuard(
      req,
      () => this.telemetry.wrap(
        "rerank",
        () => ops.createRerank(this.client, { body: req }),
        () => req,
        extractGatewayMetadata
      )
    );
  }

  makeDecision<Request extends DecisionCreateRequest>(req: Request): Promise<DecisionResponseFor<Request>> {
    return this.withLifecycleGuard(
      req,
      () => this.telemetry.wrap(
        "decisions.make",
        () => ops.makeDecision(this.client, { body: req }) as Promise<DecisionResponseFor<Request>>,
        () => req,
        extractGatewayMetadata,
      ),
    );
  }

  generateResponse(req: ResponsesRequest): Promise<ResponsesResponse> {
    return this.withLifecycleGuard(
      req,
      () => this.telemetry.wrap(
        "responses",
        () => ops.createResponse(this.client, { body: req }),
        () => req,
        extractChatMetadata
      )
    );
  }

  async *streamResponse(req: ResponsesRequest, options: PhaseoRequestOptions = {}): AsyncGenerator<string> {
    const payload = { ...req, stream: true };
    await this.maybeWarnForPayload(payload);

    const generator = async function* (this: Phaseo) {
      const res = await this.fetchImpl(`${this.basePath}/responses`, {
        method: "POST",
        headers: { ...this.headers, "Content-Type": "application/json" },
        body: JSON.stringify(payload),
        signal: options.signal
      });
      if (!res.ok || !res.body) {
        const text = await res.text();
        throw createStreamHttpError(res, text);
      }
      for await (const line of readSseLines(res)) {
        yield line;
      }
    }.bind(this);

    yield* this.telemetry.wrapStream(
      "responses",
      generator(),
      () => payload
    );
  }

  async *streamResponses(req: ResponsesRequest, options: PhaseoRequestOptions = {}): AsyncGenerator<ResponseStreamChunk> {
    // An SSE event is named on its `event:` line; data that does not name itself takes that name.
    let eventName: string | undefined;
    for await (const line of this.streamResponse(req, options)) {
      if (line.startsWith("event:")) {
        eventName = line.slice(6).trim() || undefined;
        continue;
      }
      const isData = line.startsWith("data:");
      const chunk = parseResponseStreamLine(line, isData ? eventName : undefined);
      if (isData) eventName = undefined;
      if (!chunk) continue;
      yield chunk;
    }
  }

  createBatch(req: BatchCreateRequest): Promise<BatchResponse> {
    return this.telemetry.wrap(
      "batches.create",
      () => ops.createBatch(this.client, { body: req as BatchRequest }),
      () => req,
      extractBatchMetadata
    );
  }

  /** Stream batch JSONL without buffering. Cancel the stream or signal to stop downloading. */
  async streamBatchResults(batchId: string, options: { signal?: AbortSignal } = {}): Promise<ReadableStream<Uint8Array>> {
    const res = await this.fetchImpl(`${this.basePath}/batches/${encodeURIComponent(batchId)}/results`, {
      method: "GET",
      headers: { ...this.headers, Accept: "application/x-ndjson" },
      signal: options.signal,
      redirect: "error",
    });
    if (!res.ok) throw createHttpError(res, await res.text());
    if (!res.body) throw new Error("Batch results response has no body");
    return res.body;
  }

  getBatch(batchId: string): Promise<BatchResponse> {
    return this.telemetry.wrap(
      "batches.retrieve",
      () => ops.retrieveBatch(this.client, { path: { batch_id: batchId } as any }),
      () => ({ batch_id: batchId }),
      extractBatchMetadata
    );
  }

  cancelBatch(batchId: string): Promise<BatchResponse> {
    return this.telemetry.wrap(
      "batches.cancel",
      () => ops.cancelBatch(this.client, { path: { batch_id: batchId } as any }),
      () => ({ batch_id: batchId }),
      extractBatchMetadata
    );
  }

  listBatchRequests(batchId: string, options: BatchRequestListOptions = {}): Promise<BatchRequestRowsResponse> {
    return this.telemetry.wrap(
      "batches.requests",
      () => ops.listBatchRequests(this.client, {
        path: { batch_id: batchId },
        query: {
          ...(options.limit !== undefined ? { limit: options.limit } : {}),
          ...(options.offset !== undefined ? { offset: options.offset } : {}),
          ...(options.status !== undefined ? { status: options.status } : {}),
        },
      }),
      () => ({ batch_id: batchId, ...options })
    );
  }

  waitForBatch(batchId: string, options: BatchWaitOptions = {}): Promise<BatchResponse> {
    const terminalStatuses =
      (options.terminalStatuses ?? ["completed", "failed", "cancelled", "expired"])
        .map((status) => normalizeBatchStatus(status))
        .filter((status): status is BatchTerminalStatus => Boolean(status));
    return waitForJob("batch", batchId, (id, signal) => this.withOptions({ signal }).getBatch(id), options, undefined, terminalStatuses);
  }

  createBatchAndWait(req: BatchCreateRequest, options: JobWaitOptions<BatchResponse> = {}): Promise<BatchResponse> {
    return createAndWaitForJob("batch", () => this.createBatch(req), (id, signal) => this.withOptions({ signal }).getBatch(id), options);
  }

  waitForVideo(videoId: string, options: JobWaitOptions<VideoStatusResponse> = {}): Promise<VideoStatusResponse> {
    return waitForJob("video", videoId, (id, signal) => this.withOptions({ signal }).getVideo(id), options);
  }

  generateVideoAndWait(req: VideoCreateRequest, options: JobWaitOptions<VideoStatusResponse> = {}): Promise<VideoStatusResponse> {
    return createAndWaitForJob("video", () => this.generateVideo(req), (id, signal) => this.withOptions({ signal }).getVideo(id), options);
  }

  waitForMusic(musicId: string, options: JobWaitOptions<MusicGenerateResponse> = {}): Promise<MusicGenerateResponse> {
    return waitForJob("music", musicId, (id, signal) => this.withOptions({ signal }).getMusicGeneration(id), options);
  }

  generateMusicAndWait(req: MusicGenerateRequest, options: JobWaitOptions<MusicGenerateResponse> = {}): Promise<MusicGenerateResponse> {
    return createAndWaitForJob("music", () => this.generateMusic(req), (id, signal) => this.withOptions({ signal }).getMusicGeneration(id), options);
  }

  static async verifyWebhookSignature(input: WebhookVerificationInput): Promise<boolean> {
    const timestamp = input.timestamp == null ? null : String(input.timestamp);
    if (!timestamp || !input.signature) return false;
    const body = input.body instanceof ArrayBuffer ? new Uint8Array(input.body) : input.body;
    return verifyWebhookSignatureValue({
      secret: input.secret,
      body,
      headers: {
        "x-phaseo-timestamp": timestamp,
        "x-phaseo-signature": input.signature.trim().replace(/^sha256=/i, ""),
      },
      toleranceSeconds: input.toleranceSeconds,
    });
  }

  listBatches(params: Record<string, unknown> = {}): Promise<BatchListResponse> {
    return this.telemetry.wrap(
      "batches.list",
      () => ops.listBatches(this.client, { query: params as any }),
      () => params
    );
  }

  listBatchModels(params: Record<string, unknown> = {}): Promise<BatchModelsResponse> {
    return this.telemetry.wrap(
      "batches.models",
      () => ops.listBatchModels(this.client, { query: params as any }),
      () => params
    );
  }

  listFiles(): Promise<FileListResponse> {
    return this.telemetry.wrap(
      "files.list",
      () => ops.listFiles(this.client, {}),
      () => ({})
    );
  }

  getFile(fileId: string): Promise<FileObject> {
    return this.telemetry.wrap(
      "files.retrieve",
      async () => {
        const url = new URL(`batches/files/${encodeURIComponent(fileId)}`, `${this.basePath}/`);
        const res = await this.fetchImpl(url.toString(), { method: "GET", headers: this.headers });
        if (!res.ok) {
          const text = await res.text();
          throw createHttpError(res, text);
        }
        return (await res.json()) as FileObject;
      },
      () => ({ file_id: fileId })
    );
  }

  async getFileContent(fileId: string): Promise<Uint8Array> {
    const url = new URL(`batches/files/${encodeURIComponent(fileId)}/content`, `${this.basePath}/`);
    const res = await this.fetchImpl(url.toString(), {
      method: "GET",
      headers: this.headers,
    });
    if (!res.ok) {
      const text = await res.text();
      throw createHttpError(res, text);
    }
    return new Uint8Array(await res.arrayBuffer());
  }

  async uploadFile(params: {
    purpose?: string;
    /** A `File` or `{ fileName, content, contentType? }`. Blobs, bytes and strings still work with `filename`. */
    file: UploadFileInput | Blob | BufferSource | string;
    filename?: string;
    contentType?: string;
    model?: string;
    provider?: string;
  }): Promise<FileObject> {
    return this.telemetry.wrap(
      "files.upload",
      async () => {
        const form = new FormData();
        form.append(
          "file",
          isUploadFileObject(params.file)
            ? toUploadFile(params.file)
            : toFile(params.file as Blob | BufferSource | string, params.filename, params.contentType)
        );
        if (params.purpose) {
          form.append("purpose", params.purpose);
        }
        const url = new URL("batches/files", `${this.basePath}/`);
        if (params.model) url.searchParams.set("model", params.model);
        if (params.provider) url.searchParams.set("provider", params.provider);
        const res = await this.fetchImpl(url.toString(), {
          method: "POST",
          headers: this.headers,
          body: form
        });
        if (!res.ok) {
          const text = await res.text();
          throw createHttpError(res, text);
        }
        return (await res.json()) as FileObject;
      },
      () => ({ purpose: params.purpose, model: params.model, provider: params.provider, file: "[File]" })
    );
  }

  getModels(params: Record<string, unknown> = {}): Promise<ModelListResponse> {
    return this.telemetry.wrap(
      "models.list",
      () => ops.listModels(this.client, { query: params as any }),
      () => params
    );
  }

  listProviders(params: Record<string, unknown> = {}): Promise<unknown> {
    return this.telemetry.wrap(
      "providers",
      () => ops.listProviders(this.client, { query: params as any }),
      () => params
    );
  }

  getProviderDerankStatus(
    providerId: string,
    params: Record<string, string | number | boolean> = {},
  ): Promise<unknown> {
    return this.telemetry.wrap(
      "providers.derank",
      () => ops.getProviderDerankStatus(this.client, {
        path: { provider_id: providerId } as any,
        query: params as any,
      }),
      () => ({ provider_id: providerId, ...params })
    );
  }

  getCredits(params: Record<string, unknown> = {}): Promise<unknown> {
    return this.telemetry.wrap(
      "credits",
      () => ops.getCredits(this.client, { query: params as any }),
      () => params
    );
  }

  getActivity(params: Record<string, unknown> = {}): Promise<unknown> {
    return this.telemetry.wrap(
      "activity",
      () => ops.getActivity(this.client, { query: params as any }),
      () => params
    );
  }

  listEndpoints(): Promise<unknown> {
    return this.telemetry.wrap(
      "endpoints.list",
      () => ops.listEndpoints(this.client),
      () => ({})
    );
  }

  listOrganisations(params: Record<string, unknown> = {}): Promise<unknown> {
    return this.telemetry.wrap(
      "organisations.list",
      () => ops.listOrganisations(this.client, { query: params as any }),
      () => params
    );
  }

  listPricingModels(params: Record<string, unknown> = {}): Promise<unknown> {
    return this.telemetry.wrap(
      "pricing.models",
      () => ops.listPricingModels(this.client, { query: params as any }),
      () => params
    );
  }

  calculatePricing(body: Record<string, unknown>): Promise<unknown> {
    return this.telemetry.wrap(
      "pricing.calculate",
      () => ops.calculatePricing(this.client, { body: body as any }),
      () => body
    );
  }

  listApiKeys(params: Record<string, unknown> = {}): Promise<unknown> {
    return this.telemetry.wrap(
      "provisioning.keys.list",
      () => ops.listApiKeys(this.client, { query: params as any }),
      () => params
    );
  }

  createApiKey(body: Record<string, unknown>): Promise<unknown> {
    return this.telemetry.wrap(
      "provisioning.keys.create",
      () => ops.createApiKey(this.client, { body: body as any }),
      () => body
    );
  }

  getApiKey(id: string): Promise<unknown> {
    return this.telemetry.wrap(
      "provisioning.keys.get",
      () => ops.getApiKey(this.client, { path: { id } as any }),
      () => ({ id })
    );
  }

  updateApiKey(id: string, body: Record<string, unknown>): Promise<unknown> {
    return this.telemetry.wrap(
      "provisioning.keys.update",
      () => ops.updateApiKey(this.client, { path: { id } as any, body: body as any }),
      () => ({ id, ...body })
    );
  }

  deleteApiKey(id: string): Promise<unknown> {
    return this.telemetry.wrap(
      "provisioning.keys.delete",
      () => ops.deleteApiKey(this.client, { path: { id } as any }),
      () => ({ id })
    );
  }

  listWorkspaces(params: Record<string, unknown> = {}): Promise<unknown> {
    return this.telemetry.wrap(
      "provisioning.workspaces.list",
      () => ops.listWorkspaces(this.client, { query: params as any }),
      () => params
    );
  }

  getWorkspace(id: string): Promise<unknown> {
    return this.telemetry.wrap(
      "provisioning.workspaces.get",
      () => ops.getWorkspace(this.client, { path: { id } as any }),
      () => ({ id })
    );
  }

  createWorkspace(body: Record<string, unknown>): Promise<unknown> {
    return this.telemetry.wrap(
      "provisioning.workspaces.create",
      () => ops.createWorkspace(this.client, { body: body as any }),
      () => body
    );
  }

  updateWorkspace(id: string, body: Record<string, unknown>): Promise<unknown> {
    return this.telemetry.wrap(
      "provisioning.workspaces.update",
      () => ops.updateWorkspace(this.client, { path: { id } as any, body: body as any }),
      () => ({ id, ...body })
    );
  }

  deleteWorkspace(id: string): Promise<unknown> {
    return this.telemetry.wrap(
      "provisioning.workspaces.delete",
      () => ops.deleteWorkspace(this.client, { path: { id } as any }),
      () => ({ id })
    );
  }

  getCurrentApiKey(): Promise<unknown> {
    return this.telemetry.wrap(
      "key.current",
      () => ops.getCurrentApiKey(this.client),
      () => ({})
    );
  }

  getHealth(): Promise<Healthz200Response> {
    return this.telemetry.wrap(
      "health",
      () => this.client.request<Healthz200Response>({ method: "GET", path: "/health" }),
      () => ({})
    );
  }

  getAnalytics(params: Record<string, unknown> = {}): Promise<unknown> {
    return this.telemetry.wrap(
      "analytics",
      () => ops.getActivityAlias(this.client, { query: params as any }),
      () => params
    );
  }

  async generateSpeech(body: AudioSpeechRequest): Promise<Blob> {
    await this.maybeWarnForPayload(body);
    return this.telemetry.wrap(
      "audio.speech",
      async () => {
        const res = await this.fetchImpl(`${this.basePath}/audio/speech`, {
          method: "POST",
          headers: { ...this.headers, "Content-Type": "application/json" },
          body: JSON.stringify(body)
        });
        if (!res.ok) {
          const text = await res.text();
          throw createHttpError(res, text);
        }
        return await res.blob();
      },
      () => body,
      (response) => ({
        usage: {
          audio_seconds: Math.round((response as Blob).size / 32000) // Estimate audio duration
        }
      })
    );
  }

  /**
   * Put the audio under `file` as a `File` or `{ fileName, content, contentType? }` to send a
   * multipart upload. Without `file` the request is sent as JSON (for example `file_url`).
   */
  generateTranscription(body: AudioTranscriptionRequest | Record<string, unknown>): Promise<AudioTranscriptionResponse> {
    return this.withLifecycleGuard(
      body,
      () => this.telemetry.wrap(
        "audio.transcriptions",
        () => {
          const form = audioFormData(body as Record<string, unknown>);
          return ops.createTranscription(this.client, { body: (form ?? body) as AudioTranscriptionRequest });
        },
        () => redactUploadFile(body)
      )
    );
  }

  /**
   * Put the audio under `file` as a `File` or `{ fileName, content, contentType? }` to send a
   * multipart upload. Without `file` the request is sent as JSON (for example `file_url`).
   */
  generateTranslation(body: AudioTranslationRequest | Record<string, unknown>): Promise<AudioTranslationResponse> {
    return this.withLifecycleGuard(
      body,
      () => this.telemetry.wrap(
        "audio.translations",
        () => {
          const form = audioFormData(body as Record<string, unknown>);
          return ops.createTranslation(this.client, { body: (form ?? body) as AudioTranslationRequest });
        },
        () => redactUploadFile(body)
      )
    );
  }

  async getGeneration(id: string): Promise<GenerationResponse> {
    return this.telemetry.wrap(
      "generations.retrieve",
      () => ops.getGeneration(this.client, { query: { id } }),
      () => ({ id }),
      extractGatewayMetadata
    );
  }

}

function snapshotMessages(messages: ChatMessageInput[]): ChatMessage[] {
  if (!Array.isArray(messages)) throw new TypeError("messages must be an array");
  return messages.slice() as unknown as ChatMessage[];
}

async function* readSseLines(res: Response): AsyncGenerator<string> {
  const reader = res.body!.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      // The buffered prefix has no newline. Only scan the newly decoded text.
      const chunk = decoder.decode(value, { stream: true });
      let start = 0;
      let idx;
      while ((idx = chunk.indexOf("\n", start)) !== -1) {
        const line = (buffer + chunk.slice(start, idx)).trim();
        buffer = "";
        start = idx + 1;
        if (!line) continue;
        yield line;
      }
      buffer += chunk.slice(start);
    }
    if (buffer.trim()) {
      yield buffer.trim();
    }
  } finally {
    reader.releaseLock();
  }
}

function parseChatStreamLine(line: string): ChatStreamChunk | null {
  const parsed = parseSseJson(line);
  if (parsed === null) return null;
  if (!isRecord(parsed)) {
    return {
      raw: parsed,
      text: "",
      usage: null,
      reasoningTokens: null
    };
  }

  const usage = extractUsage(parsed);
  return {
    ...parsed,
    text: extractChatChunkText(parsed),
    usage,
    reasoningTokens: extractReasoningTokens(usage)
  };
}

function parseResponseStreamLine(line: string, eventName?: string): ResponseStreamChunk | null {
  const parsed = parseSseJson(line);
  if (parsed === null) return null;
  if (!isRecord(parsed)) {
    return {
      raw: parsed,
      text: "",
      usage: null,
      reasoningTokens: null
    };
  }

  const event = eventName && typeof parsed.type !== "string" ? { ...parsed, type: eventName } : parsed;
  const usage = extractUsage(event);
  return {
    ...event,
    // A `.done` event repeats text already streamed as deltas; `text` stays empty and the full text moves to `fullText`.
    ...(isDoneEvent(event) && typeof event.text === "string" ? { fullText: event.text } : {}),
    text: extractResponseChunkText(event),
    usage,
    reasoningTokens: extractReasoningTokens(usage)
  };
}

function parseMessageStreamLine(line: string): MessageStreamChunk | null {
  const parsed = parseSseJson(line);
  if (parsed === null) return null;
  if (!isRecord(parsed)) {
    return {
      raw: parsed,
      text: "",
      usage: null,
      reasoningTokens: null
    };
  }

  const usage = extractUsage(parsed);
  return {
    ...parsed,
    text: extractMessageChunkText(parsed),
    usage,
    reasoningTokens: extractReasoningTokens(usage)
  };
}

function parseImageStreamLine(line: string): ImageStreamChunk | null {
  const parsed = parseSseJson(line);
  if (parsed === null) return null;
  return isRecord(parsed) ? parsed : { raw: parsed };
}

function appendMultipartFields(form: FormData, fields: object): void {
  for (const [key, value] of Object.entries(fields)) {
    if (value === undefined || value === null) continue;
    if (Array.isArray(value)) {
      for (const item of value) form.append(key, item as string | Blob);
      continue;
    }
    form.append(key, value as string | Blob);
  }
}

// SSE field lines that never carry a payload: `event:`, `id:`, `retry:` and `:` comments.
const SSE_NON_DATA_LINE = /^(?:event|id|retry)?:/;

function parseSseJson(line: string): unknown | null {
  if (!line.startsWith("data:") && SSE_NON_DATA_LINE.test(line.trimStart())) return null;
  const data = line.startsWith("data:") ? line.slice(5).trim() : line.trim();
  if (!data || data === "[DONE]") return null;
  try {
    return JSON.parse(data);
  } catch {
    return data;
  }
}

function extractChatChunkText(chunk: Record<string, unknown>): string {
  const choices = Array.isArray(chunk.choices) ? chunk.choices : [];
  return choices
    .map((choice) => {
      if (!isRecord(choice) || !isRecord(choice.delta)) return "";
      const content = choice.delta.content;
      return typeof content === "string" ? content : "";
    })
    .join("");
}

function isDoneEvent(chunk: Record<string, unknown>): boolean {
  return typeof chunk.type === "string" && chunk.type.endsWith(".done");
}

/**
 * Text streamed by this event. Only delta events add text: `.done`, `response.completed` and
 * other typed events repeat what the deltas already sent, so summing `text` gives the answer once.
 */
function extractResponseChunkText(chunk: Record<string, unknown>): string {
  // Reasoning and function-call argument deltas are not reply text.
  if (typeof chunk.type === "string" && chunk.type.endsWith(".delta") && chunk.type !== "response.output_text.delta") return "";
  if (typeof chunk.delta === "string") return chunk.delta;
  if (typeof chunk.type === "string" && !chunk.type.endsWith(".delta")) return "";
  if (typeof chunk.text === "string") return chunk.text;
  if (typeof chunk.output_text === "string") return chunk.output_text;
  if (isRecord(chunk.response) && typeof chunk.response.output_text === "string") {
    return chunk.response.output_text;
  }
  return "";
}

function extractMessageChunkText(chunk: Record<string, unknown>): string {
  if (isRecord(chunk.delta) && typeof chunk.delta.text === "string") {
    return chunk.delta.text;
  }
  if (typeof chunk.text === "string") return chunk.text;
  if (isRecord(chunk.content_block) && typeof chunk.content_block.text === "string") {
    return chunk.content_block.text;
  }
  return "";
}

function extractUsage(chunk: Record<string, unknown>): GatewayStreamUsage | null {
  if (isRecord(chunk.usage)) return chunk.usage as GatewayStreamUsage;
  if (isRecord(chunk.response) && isRecord(chunk.response.usage)) {
    return chunk.response.usage as GatewayStreamUsage;
  }
  if (isRecord(chunk.message) && isRecord(chunk.message.usage)) {
    return chunk.message.usage as GatewayStreamUsage;
  }
  return null;
}

function extractReasoningTokens(usage: GatewayStreamUsage | null): number | null {
  if (!usage) return null;
  return (
    readNumber(usage.reasoningTokens) ??
    readNumber(usage.reasoning_tokens) ??
    readNumber(usage.completion_tokens_details?.reasoning_tokens) ??
    readNumber(usage.output_tokens_details?.reasoning_tokens)
  );
}

function readNumber(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

/**
 * Compatibility layers - Drop-in replacements for OpenAI and Anthropic SDKs
 *
 * Usage:
 *   import { OpenAI } from '@phaseo/sdk/compat/openai';
 *   import { Anthropic } from '@phaseo/sdk/compat/anthropic';
 */
export { OpenAI } from "./compat/openai.js";
export { Anthropic } from "./compat/anthropic.js";

/**
 * Re-export compatibility types
 */
export type {
  ChatCompletionCreateParams,
  ChatCompletionCreateParamsStreaming,
  ChatCompletionCreateParamsNonStreaming,
  ImageGenerateParams,
  AudioSpeechCreateParams,
  ModerationCreateParams
} from "./compat/openai.js";

export type {
  MessageCreateParams,
  MessageCreateParamsStreaming,
  MessageCreateParamsNonStreaming,
  Message,
  MessageParam,
  ContentBlock,
  MessageRole
} from "./compat/anthropic.js";

export default Phaseo;

function resolveApiKey(explicit?: string | ApiKeyProvider): string | ApiKeyProvider {
  if (typeof explicit === "function") return explicit;
  const key = explicit ?? readEnv("PHASEO_API_KEY");
  if (!key) {
    throw new Error(
      "Missing API key. Pass `{ apiKey }` to `new Phaseo(...)` or set `PHASEO_API_KEY`. ",
    );
  }
  return key;
}

function readEnv(name: string): string | undefined {
  if (typeof process !== "undefined" && process?.env) {
    return process.env[name];
  }
  return undefined;
}

function createHttpError(response: Response, text: string): PhaseoHttpError {
  return new PhaseoHttpError({
    status: response.status,
    statusText: response.statusText,
    body: parseResponseBody(text),
    headers: Object.fromEntries(response.headers.entries())
  });
}

function createStreamHttpError(response: Response, text: string): PhaseoHttpError {
  return new PhaseoHttpError({
    status: response.status,
    statusText: response.statusText,
    body: parseResponseBody(text),
    headers: Object.fromEntries(response.headers.entries()),
    message: `Stream request failed: ${response.status} ${response.statusText}${formatErrorBodySuffix(parseResponseBody(text))}`
  });
}

function parseResponseBody(text: string): unknown {
  if (!text) return undefined;
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}

function formatErrorBodySuffix(body: unknown): string {
  if (body === undefined || body === null || body === "") {
    return "";
  }
  if (typeof body === "string") {
    return ` - ${body}`;
  }
  try {
    return ` - ${JSON.stringify(body)}`;
  } catch {
    return "";
  }
}

function extractModelIdFromPayload(payload: unknown): string | null {
  if (!payload || typeof payload !== "object") return null;
  const obj = payload as Record<string, unknown>;
  const direct =
    asTrimmedString(obj.model) ??
    asTrimmedString(obj.model_id);
  if (direct) return direct;

  const nestedCandidates = [
    obj.body,
    obj.payload,
    obj.request,
    obj.params
  ];
  for (const candidate of nestedCandidates) {
    if (!candidate || typeof candidate !== "object") continue;
    const nested = candidate as Record<string, unknown>;
    const nestedModelId =
      asTrimmedString(nested.model) ??
      asTrimmedString(nested.model_id);
    if (nestedModelId) return nestedModelId;
  }

  return null;
}

function toModelLifecycleInfo(
  model: DataModelLike & { lifecycle?: Record<string, unknown> | null },
  fallbackModelId: string
): ModelLifecycleInfo {
  const lifecycle = (model.lifecycle ?? {}) as Record<string, unknown>;
  const modelId =
    asTrimmedString(model.model_id) ??
    asTrimmedString(model.id) ??
    fallbackModelId;
  const sourceStatus =
    asTrimmedString(model.status) ??
    asTrimmedString(lifecycle.status) ??
    null;

  const deprecationDate =
    asTrimmedString(lifecycle.deprecation_date) ??
    asTrimmedString(model.deprecation_date) ??
    null;
  const retirementDate =
    asTrimmedString(lifecycle.retirement_date) ??
    asTrimmedString(model.retirement_date) ??
    null;

  const status = normalizeLifecycleStatus(
    asTrimmedString(lifecycle.status) ?? asTrimmedString(model.status),
    deprecationDate,
    retirementDate
  );
  const replacementModelId = asTrimmedString(lifecycle.replacement_model_id) ?? null;
  const message =
    asTrimmedString(lifecycle.message) ??
    buildLifecycleMessage(status, modelId, deprecationDate, retirementDate, replacementModelId);

  return {
    modelId,
    status,
    sourceStatus,
    deprecationDate,
    retirementDate,
    replacementModelId,
    message,
  };
}

function normalizeLifecycleStatus(
  status: string | null,
  deprecationDate: string | null,
  retirementDate: string | null
): ModelLifecycleInfo["status"] {
  const now = Date.now();
  const retirementAt = parseDateMs(retirementDate);
  if (retirementAt !== null && retirementAt <= now) return "retired";

  const normalized = (status ?? "").trim().toLowerCase();
  if (normalized === "retired") return "retired";

  const deprecatedAt = parseDateMs(deprecationDate);
  if (deprecatedAt !== null && deprecatedAt <= now) return "deprecated";
  if (normalized === "deprecated") return "deprecated";

  return "active";
}

function buildLifecycleMessage(
  status: ModelLifecycleInfo["status"],
  modelId: string,
  deprecationDate: string | null,
  retirementDate: string | null,
  replacementModelId: string | null
): string | null {
  const replacement = replacementModelId ? ` Use "${replacementModelId}" instead.` : "";
  if (status === "retired") {
    if (retirementDate) {
      return `[phaseo] Model "${modelId}" is retired as of ${retirementDate}.${replacement}`;
    }
    return `[phaseo] Model "${modelId}" is retired.${replacement}`;
  }
  if (status === "deprecated") {
    if (retirementDate) {
      return `[phaseo] Model "${modelId}" is deprecated and scheduled for retirement on ${retirementDate}.${replacement}`;
    }
    if (deprecationDate) {
      return `[phaseo] Model "${modelId}" has been deprecated since ${deprecationDate}.${replacement}`;
    }
    return `[phaseo] Model "${modelId}" is deprecated.${replacement}`;
  }
  return null;
}

const ACTIVE_MODEL_SOURCE_STATUSES = new Set(["active", "available"]);
const INACTIVE_MODEL_SOURCE_STATUSES = new Set([
  "deprecated",
  "retired",
  "withheld",
  "announced",
  "rumoured",
  "rumored",
  "unavailable",
  "disabled",
  "internal",
  "private",
  "removed",
  "sunset",
  "eol",
  "end_of_life",
  "end-of-life",
]);

function normalizeSourceStatus(value: string | null | undefined): string | null {
  if (!value) return null;
  const normalized = value.trim().toLowerCase();
  return normalized.length > 0 ? normalized : null;
}

function isModelRequestableForInference(info: ModelLifecycleInfo): boolean {
  if (info.status !== "active") return false;
  const sourceStatus = normalizeSourceStatus(info.sourceStatus);
  if (!sourceStatus) return true;
  if (ACTIVE_MODEL_SOURCE_STATUSES.has(sourceStatus)) return true;
  if (INACTIVE_MODEL_SOURCE_STATUSES.has(sourceStatus)) return false;
  return false;
}

function buildInactiveModelRequestMessage(info: ModelLifecycleInfo): string {
  if (info.status !== "active") {
    return (
      info.message ??
      buildLifecycleMessage(
        info.status,
        info.modelId,
        info.deprecationDate,
        info.retirementDate,
        info.replacementModelId
      ) ??
      `[phaseo] Model "${info.modelId}" is not active for inference.`
    );
  }

  const sourceStatus = normalizeSourceStatus(info.sourceStatus) ?? "unknown";
  const replacement = info.replacementModelId ? ` Use "${info.replacementModelId}" instead.` : "";
  return `[phaseo] Model "${info.modelId}" is not active for inference (status: ${sourceStatus}).${replacement}`;
}

function normalizeBatchStatus(value: unknown): BatchTerminalStatus | null {
  const normalized = asTrimmedString(value)?.toLowerCase();
  if (!normalized) return null;
  if (normalized === "canceled") return "cancelled";
  if (normalized === "completed" || normalized === "failed" || normalized === "cancelled" || normalized === "expired") {
    return normalized;
  }
  return null;
}

function asTrimmedString(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const normalized = value.trim();
  return normalized ? normalized : null;
}

function parseDateMs(value: string | null): number | null {
  if (!value) return null;
  const parsed = Date.parse(value);
  return Number.isNaN(parsed) ? null : parsed;
}

function isUploadFileObject(value: unknown): value is UploadFileInput {
  return Boolean(value) && typeof value === "object" && "fileName" in (value as object) && "content" in (value as object);
}

function redactUploadFile(body: unknown): unknown {
  if (!body || typeof body !== "object" || !("file" in body)) return body;
  return { ...(body as Record<string, unknown>), file: "[File]" };
}
