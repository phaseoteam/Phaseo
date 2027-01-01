# @phaseo/sdk

Official TypeScript and JavaScript SDK for Phaseo Gateway.

## Request controls and debugging

`client.withOptions({ timeoutMs: 30_000, signal, maxRetries: 2 })` returns an
independent client that applies those controls to every resource, stream and media
request. Timeouts cover response reading. GET/HEAD retries respect `Retry-After`;
POST requests are never automatically retried, including after ambiguous timeouts.
`maxRetries` defaults to zero. Stopping a local request does not cancel remote work.

TypeScript `timeoutMs` is a total HTTP deadline (60 seconds by default), including
active streams and downloads; increase it for longer transfers. Python's HTTPX
`timeout` bounds network inactivity instead. Job waiting timeouts in both SDKs
bound the overall polling workflow, separately from HTTP timeouts.

Use `responseMetadata(result)` from `@phaseo/sdk` for `requestId`, `traceUrl` and
HTTP status. `PhaseoHttpError` retains the body and headers and exposes `code`,
`requestId`, `traceUrl` and `retryAfterMs` where supplied by the gateway.

## Complete workflows

- `music.start(request)`, `videos.start(request)` and `batches.start(request)` return
  handles with `id`, `result()`, `events()` and `toJSON()`. Persist `{ kind, id }`
  and reconstruct with the matching resource's `resume(id)`. `result()` rejects
  failed jobs; `events()` yields terminal failures for inspection. Only video and
  batch handles support remote `cancel()`.
- `videos.streamContent(id)` and `downloadTo(stream, writable)` avoid buffering an
  entire video. File uploads accept `File`, `Blob`, bytes or text content;
  `toFile(content, filename, contentType)` supplies explicit media metadata.
- `batchResults(await client.batches.streamResults(id))` incrementally parses
  JSONL, including failed rows. `matchBatchResult(row, inputsByCustomId)` matches
  results to original inputs without relying on result order.
- `responses.parse(request, schema)` validates the completed JSON output using a
  Zod-compatible `.parse()` function and returns its inferred type. Configure
  structured output in the request too; validation does not retry generation.
  `collectStream(client.streamResponses(request))` collects text and final usage.
- `checkModelCapabilities(id, { inputTypes, outputTypes, endpoints, parameters,
  parameterValues })` checks current catalogue metadata. It requires one active
  provider offer to support the combination and validates advertised values,
  numeric ranges and steps. Unknown metadata is reported, not assumed supported.
  This is a preflight check, not a provider execution guarantee.
- `models.checkParameters(id, values, { endpoint, provider })` reads the live
  provider endpoint metadata and returns structured support states that a UI can
  highlight directly. It reports matching routes and marks each parameter as
  `supported`, `partial`, `unsupported`, or `unknown`.

```ts
const support = await client.models.checkParameters(
  "openai/gpt-5",
  { temperature: 0.7, top_p: 0.9 },
  { endpoint: "responses" },
);

for (const parameter of support.parameters) {
  console.log(parameter.name, parameter.status, parameter.issues);
}

const preflight = await client.models.preflight({ model: "openai/gpt-5", input: "Hello", temperature: 0.7 });
for await (const video of client.videos.all({ limit: 50 })) console.log(video.id);
```

`videos.pages()` / `batches.pages()` yield response pages; `all()` yields items and
advances by the number actually returned. Preflight excludes prompt content and
Phaseo routing metadata, then checks every generation parameter against live routes.

Use `models.capabilities(id)` when you need the complete live endpoint rows,
constraints, providers, routing state, and pricing. Parameter checks are explicit
so they do not add a discovery request to every generation call. Catalogue
metadata is a routing preflight; the gateway still validates the final request.

## Test without provider charges

```ts
import { Phaseo } from "@phaseo/sdk";
import { createMockTransport } from "@phaseo/sdk/testing";

const mock = createMockTransport([
  { method: "GET", path: "/v1/videos/video_1", json: { id: "video_1", status: "completed" } },
]);
const client = new Phaseo({ apiKey: "test", fetchImpl: mock.fetchImpl });
await client.videos.resume("video_1").result();
mock.assertDone();
```

Fixtures are ordered and unexpected requests fail locally. `jobFixtures` creates
queued/running/completed or failed job sequences. Include catalogue lookups in
fixtures when using generation methods that perform lifecycle validation. Mock
tests validate application behavior, not live provider compatibility.

## Installation

```bash
npm install @phaseo/sdk
```

## Quick start

```ts
import Phaseo from "@phaseo/sdk";

const client = new Phaseo({
  apiKey: process.env.PHASEO_API_KEY,
  // baseUrl: "https://api.phaseo.app/v1",
});

const response = await client.responses.create({
  model: "google/gemma-3-27b:free",
  input: "Reply with: TypeScript SDK works",
});

console.log(response.output_text);
```

To attribute usage to one of your own applications, provide app metadata explicitly:

```ts
const client = new Phaseo({
  apiKey: process.env.PHASEO_API_KEY,
  app: {
    id: "support-console",
    name: "Support Console",
    url: "https://support.example.com",
  },
});
```

App attribution is optional and is never inferred from the SDK itself.

### Trusted workloads (OIDC tokens instead of an API key)

Workspaces in the trusted workloads beta can let Vercel deployments and GitHub Actions jobs call Phaseo with their short-lived OIDC token instead of an API key. Set up a trust policy in Settings → API Keys → Trusted workloads, then pass a function as `apiKey`. It is called before every request and retry, so each request uses a current token.

The SDK includes a function for each platform. Each fetches a token issued for `https://api.phaseo.app` and reuses it until a minute before it expires:

```ts
import Phaseo, { githubActionsToken, vercelToken } from "@phaseo/sdk";

// GitHub Actions: the job needs `permissions: id-token: write`.
const ci = new Phaseo({ apiKey: githubActionsToken() });

// Vercel: exchanges the deployment's token (VERCEL_OIDC_TOKEN, or `token`) for one issued to Phaseo.
const app = new Phaseo({ apiKey: vercelToken() });
```

In Vercel Functions the deployment's token arrives on each request as the `x-vercel-oidc-token` header. Pass it with `vercelToken({ token: () => request.headers.get("x-vercel-oidc-token") ?? "" })`, or use `getVercelOidcToken({ audience: "https://api.phaseo.app" })` from the server entry of `@vercel/oidc` 4.x, which reads it for you:

```ts
import { getVercelOidcToken } from "@vercel/oidc";

const client = new Phaseo({
  apiKey: () => getVercelOidcToken({ audience: "https://api.phaseo.app" }),
});
```

## Regional text routing

Select `eu` or `us` to restrict Chat Completions, Responses, and Messages to
matching regional provider routes:

```ts
const client = new Phaseo({
  apiKey: process.env.PHASEO_API_KEY,
  region: "eu",
});
```

Regional endpoints currently accept text-only requests. This is regional
provider routing, not an end-to-end data residency guarantee. `region` cannot be
combined with a custom `baseUrl`.

## Generating a 3D asset (beta)

On an enabled route, submit either a prompt or a front image. Save the job ID so you can resume polling after a local timeout. Stopping the wait leaves the remote job running.

```ts
const job = await client.threeD.create({ model: "tencent/hy-3d-3.6", prompt: "A ceramic teapot" });
const result = await client.threeD.wait(job.id);
const link = await client.threeD.content(result.id);
```

Download the GLB from `link.url` without sending the Phaseo API key. Request a fresh link if the signature expires while the asset is still available.

## Waiting for music, video, and batches

Submit once and wait for completion, whether the model returns immediately or needs polling:

```ts
const music = await client.music.generateAndWait(
  { model: process.env.PHASEO_MUSIC_MODEL!, prompt: "Gentle instrumental piano" },
  { timeoutMs: 600_000, intervalMs: 5_000, onPoll: (job) => console.log(job.id, job.status) },
);
```

| Resource | Submit and wait for success | Wait for an existing job |
| --- | --- | --- |
| Music | `music.generateAndWait(request, options)` | `music.wait(id, options)` |
| Video | `videos.generateAndWait(request, options)` | `videos.wait(id, options)` |
| Batch | `batches.createAndWait(request, options)` | `batches.wait(id, options)` |

The same helpers are available as `generateMusicAndWait`, `generateVideoAndWait`, `createBatchAndWait`, `waitForMusic`, `waitForVideo`, and `waitForBatch` on the client.

All helpers return the full response. Submit-and-wait throws `JobFailedError` for failed, cancelled, or expired jobs; `error.response` preserves provider errors and other fields. Wait-by-ID returns any terminal response for inspection. A completed batch may still contain failed individual requests: inspect `request_counts`, `error_file_id`, or `batches.listRequests()`.

Options are `intervalMs` (default 5 seconds, minimum 250 ms), `timeoutMs` (default 30 minutes), `signal`, and `onPoll`. Submit-and-wait's waiting timeout starts after creation returns; it does not extend the client's HTTP request timeout or turn the gateway's synchronous submission into a background job. Callbacks receive the initial response and each retrieved snapshot.

`JobTimeoutError` and `JobCancelledError` expose `jobId` and `lastResponse`; resume with `.wait(error.jobId)`. An `AbortSignal` stops local waiting and the in-flight polling request, but does not cancel the remote generation. No submission is automatically retried. Existing `.create()` and `.get()` methods remain direct HTTP calls. Retain the ID yourself when using those methods.

## Streaming example

```ts
import Phaseo from "@phaseo/sdk";

const client = new Phaseo({
  apiKey: process.env.PHASEO_API_KEY,
});

let response = "";
for await (const chunk of client.streamChat({
  model: "google/gemma-3-27b:free",
  messages: [{ role: "user", content: "Stream hi" }],
})) {
  if (chunk.text) {
    response += chunk.text;
    process.stdout.write(chunk.text);
  }

  if (chunk.reasoningTokens) {
    console.log("\nReasoning tokens:", chunk.reasoningTokens);
  }
}
```

## Drop-in compatibility

The SDK includes compatibility layers for OpenAI and Anthropic-style clients.

```ts
import { OpenAI } from "@phaseo/sdk/compat/openai";
import { Anthropic } from "@phaseo/sdk/compat/anthropic";

const openai = new OpenAI({ apiKey: process.env.PHASEO_API_KEY });
const anthropic = new Anthropic({ apiKey: process.env.PHASEO_API_KEY });
```

Compatibility guide: [COMPAT_GUIDE.md](./COMPAT_GUIDE.md)

## Common methods

- `client.responses.create(...)`
- `client.chat.completions.create(...)`
- `client.messages.create(...)`
- `client.streamChat(...)`, `client.streamResponses(...)`, and `client.streamMessages(...)` for parsed text streaming chunks with `text`, `usage`, and `reasoningTokens`
- `client.streamImage(...)` and `client.streamImageEdit(...)` for incremental image-generation and image-edit events
- `client.models.list(...)`
- `client.models.capabilities(modelId)`
- `client.models.checkParameters(modelId, values, options)`
- `client.listOrganisations(...)` for paginated `/organisations` discovery
- `client.listPricingModels(...)` for `/pricing/models` catalogue pricing discovery
- `client.calculatePricing(...)` for `/pricing/calculate` usage estimation
- `client.listProviders(...)`, `client.getCredits(...)`, `client.getActivity(...)`, and `client.getAnalytics(...)` for provider discovery and management-key usage surfaces
- `client.listApiKeys(...)` for management-key `/keys` discovery
- `client.createApiKey(...)`, `client.updateApiKey(id, ...)`, and `client.deleteApiKey(id)` for management-key API-key lifecycle changes
- `client.getApiKey(id)` for management-key `/keys/{id}` lookup
- `client.listWorkspaces(...)`, `client.getWorkspace(id)`, `client.createWorkspace(...)`, `client.updateWorkspace(id, ...)`, and `client.deleteWorkspace(id)` for management-key workspace lifecycle management
- `client.getCurrentApiKey()`
- `client.getHealth()`
- `client.models.getDeprecationInfo(modelId)`
- `client.models.validate(modelId)`
- `client.ocr.create(...)`, `client.rerank.create(...)`, and `client.music.create(...)` for OCR, rerank, and music generation
- `client.extractions.create(...)` for typed extraction with nullable values and model-reported confidence
- `client.dataModels.list(...)` for `/data/models`

Model discovery supports the public `/gateway/models` filters, including `provider`, `provider_status`, `provider_routing_status`, `model_routing_status`, `capability_status`, `provider_availability_status`, `provider_availability_reason`, `status`, `organisation`, `endpoints`, `input_types`, `output_types`, `params`, `availability`, `limit`, and `offset`.

Use `provider_availability_reason` with `availability: "all"` when you want rollout-state entries such as `preview_only`, `provider_not_ready`, `gated`, `access_limited`, `region_limited`, `project_limited`, `paused`, or `soft_blocked`. Use `capability_status` with `availability: "all"` when you want non-routable endpoint mappings such as `coming_soon` or `internal_testing`.

```ts
const models = await client.models.list({
  provider: ["anthropic"],
  provider_status: ["beta", "not_ready"],
  provider_availability_reason: ["preview_only", "provider_not_ready"],
  capability_status: ["coming_soon", "internal_testing"],
  availability: "all",
});
```

## Async job websocket helpers

Batch and video operations can expose a websocket lifecycle stream at `/v1/async/{kind}/{id}/ws`.

```ts
const batch = await client.batches.create({
  endpoint: "/v1/responses",
  input_file_id: "file_123",
  completion_window: "24h",
  webhook: {
    url: "https://example.com/phaseo/webhooks",
    secret: process.env.PHASEO_WEBHOOK_SECRET,
    events: ["batch.progress", "batch.completed", "batch.failed"],
  },
});

const video = await client.videos.create({
  model: "google/veo-3",
  prompt: "orbital reveal",
  webhook: {
    url: "https://example.com/phaseo/webhooks",
    secret: process.env.PHASEO_WEBHOOK_SECRET,
    events: ["video.progress", "video.completed", "video.failed"],
  },
});

const genericSocketUrl = client.getAsyncJobWebSocketUrl("video", "video_123");
```

## Realtime voice (beta)

`client.realtime.connect()` creates a realtime session and opens the relay WebSocket (global `WebSocket` in Node.js 22+, or the `ws` package). It sends your API key, so run it on your server. For browser calls, create the session on your server with `client.realtime.createSession()` and join it in the browser with `connectRealtimeSession(info)`, which needs only the session's `client_secret`. Provider events pass through unchanged.

```ts
const session = await client.realtime.connect({ model: "openai/gpt-realtime-2", voice: "marin" });
session.onWarning((warning) => console.warn(warning.code));
session.on("response.output_audio.delta", (event) => play(event.delta as string));
session.sendAudio(pcm16Chunk); // PCM16 bytes; base64 is handled for you
const ended = await session.end({ reason: "caller hung up" }); // session.ended: reason, usage, cost, billing_status
```

If the socket closes without `session.ended`, `end()` rejects with `RealtimeSessionClosedError`, whose `finalBill` is the `GET /v1/generations?id=realtime%3A<session_id>` lookup for the final cost.

## Batch jobs

Use batch helpers when you want deferred execution with polling and webhooks. Batch jobs support OpenAI, Anthropic, Google Gemini, Mistral, xAI, Groq, and Together AI through the requested `model`; `provider` is only needed as an advanced routing constraint.

```ts
const batch = await client.batches.create({
  model: "openai/gpt-5-mini",
  prompts: [
    "Summarize this record.",
    "Classify this support ticket.",
  ],
  system: "Be concise.",
  max_tokens: 256,
  completion_window: "24h",
  webhook_endpoint_id: "we_123",
});

const completed = await client.batches.wait(batch.id!, {
  intervalMs: 5000,
  timeoutMs: 30 * 60 * 1000,
});

const rows = await client.batches.listRequests(completed.id!, {
  status: "completed",
});
```

For large prebuilt JSONL inputs, upload with `client.uploadFile({ model, purpose: "batch", file })` and create the batch with `input_file_id`. The default path above lets Phaseo create provider files or inline requests for you.

For completed Anthropic batches, `await client.batches.streamResults(batchId, { signal })` returns the original JSONL as a `ReadableStream<Uint8Array>`. Pipe it to a file without buffering; cancel the stream or abort the signal to stop early. This download has no fixed total timeout and does not add inference charges.

Webhook consumers can verify Phaseo signatures before processing the payload:

```ts
const body = await request.text();
const verified = await Phaseo.verifyWebhookSignature({
  body,
  secret: process.env.PHASEO_BATCH_WEBHOOK_SECRET!,
  timestamp: request.headers.get("x-phaseo-timestamp"),
  signature: request.headers.get("x-phaseo-signature"),
  toleranceSeconds: 300,
});
```

## Free and paid models

- Models with `:free` in the model ID can be called with zero deposited credits.
- Paid models require available wallet balance.

## Model lifecycle warnings

Deprecation warnings are enabled by default.

```ts
const client = new Phaseo({
  apiKey: process.env.PHASEO_API_KEY,
  enableDeprecationWarnings: true,
  warningsAsErrors: false,
  logger: (level, message, meta) => {
    console.log(level, message, meta);
  },
});
```

Before a model's first request, the client looks it up once with `GET /models` and refuses models that are not active. Pass `modelLifecycleChecks: false` to skip that lookup and let the gateway answer for the model; `client.models.validate()` still checks a model on demand.

## Environment variables

- `PHASEO_API_KEY` (required unless passed in code)
- `PHASEO_BASE_URL` (optional, defaults to `https://api.phaseo.app/v1`)

## Devtools

```ts
import { Phaseo, createPhaseoDevtools } from "@phaseo/sdk";

const client = new Phaseo({
  apiKey: process.env.PHASEO_API_KEY,
  devtools: createPhaseoDevtools({
    directory: ".phaseo-devtools",
    captureHeaders: true,
  }),
});
```

Viewer:

```bash
npx @phaseo/devtools-viewer
```

## Regeneration and local checks

- Regenerate generated client: `pnpm openapi:gen:ts`
- Run local compatibility tests: `pnpm --filter @phaseo/sdk test`
- Build package: `pnpm --filter @phaseo/sdk build`
- Run live smoke tests explicitly: `pnpm --filter @phaseo/sdk test:smoke`
