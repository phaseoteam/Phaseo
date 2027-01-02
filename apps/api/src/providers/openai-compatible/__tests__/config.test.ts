// Purpose: Provider adapter module.
// Why: Encapsulates provider-specific configuration and endpoint mapping.
// How: Exposes provider-specific helpers for routing and execution.

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { openAICompatHeaders, openAICompatUrl, resolveOpenAICompatKey, resolveOpenAICompatRoute } from "../config";
import { setupRuntimeFromEnv, setupTestRuntime, teardownTestRuntime } from "../../../../tests/helpers/runtime";

beforeAll(() => {
	setupTestRuntime();
});

afterAll(() => {
	teardownTestRuntime();
});

describe("resolveOpenAICompatRoute", () => {
	// https://docs.venice.ai/guides/features/responses-api: only openai-* models (not
	// openai-gpt-oss-120b) are served natively; /chat/completions is the complete option.
	it("sends Venice's non-OpenAI models to Chat Completions", () => {
		expect(resolveOpenAICompatRoute("venice", "zai-org-glm-5")).toBe("chat");
		expect(resolveOpenAICompatRoute("venice", "openai-gpt-oss-120b")).toBe("chat");
		expect(resolveOpenAICompatRoute("venice", "openai-gpt-54")).toBe("responses");
	});

	it("sends SambaNova models without Responses support to Chat Completions", () => {
		expect(resolveOpenAICompatRoute("sambanova", "DeepSeek-V3.2")).toBe("chat");
		expect(resolveOpenAICompatRoute("sambanova", "Meta-Llama-3.3-70B-Instruct")).toBe("chat");
		expect(resolveOpenAICompatRoute("sambanova", "gpt-oss-120b")).toBe("responses");
		expect(resolveOpenAICompatRoute("sambanova", "MiniMax-M3")).toBe("responses");
	});

	it("routes openai chat-only models to chat", () => {
		expect(resolveOpenAICompatRoute("openai", "openai/gpt-audio")).toBe("chat");
		expect(resolveOpenAICompatRoute("openai", "gpt-audio-mini")).toBe("chat");
	});

	it("routes openai legacy text-completion models to chat", () => {
		expect(resolveOpenAICompatRoute("openai", "openai/babbage-002")).toBe("chat");
		expect(resolveOpenAICompatRoute("openai", "davinci-002")).toBe("chat");
	});

	it("routes xai aliases to responses", () => {
		expect(resolveOpenAICompatRoute("spacex-ai", "grok-4")).toBe("responses");
		expect(resolveOpenAICompatRoute("x-ai", "grok-4")).toBe("responses");
		expect(resolveOpenAICompatRoute("xai", "grok-4")).toBe("responses");
	});

	it("routes production provider set to expected upstream route", () => {
		expect(resolveOpenAICompatRoute("openai", "gpt-4.1")).toBe("responses");
		expect(resolveOpenAICompatRoute("ambient", "z-ai/glm-5.2")).toBe("responses");
		expect(resolveOpenAICompatRoute("baidu", "ernie-5.0")).toBe("responses");
		expect(resolveOpenAICompatRoute("spacex-ai", "grok-4")).toBe("responses");
		expect(resolveOpenAICompatRoute("x-ai", "grok-4")).toBe("responses");
		expect(resolveOpenAICompatRoute("xai", "grok-4")).toBe("responses");

			expect(resolveOpenAICompatRoute("arcee", "arcee-ai/coder-large")).toBe("chat");
			expect(resolveOpenAICompatRoute("arcee-ai", "coder-large")).toBe("chat");
			expect(resolveOpenAICompatRoute("akashml", "DeepSeek-V3.2")).toBe("chat");
			expect(resolveOpenAICompatRoute("baseten", "openai/gpt-oss-120b")).toBe("chat");
			expect(resolveOpenAICompatRoute("byteplus", "seed-2-0-lite-260228")).toBe("responses");
		expect(resolveOpenAICompatRoute("chutes", "Qwen/Qwen3-235B-A22B-Thinking-2507")).toBe("chat");
		expect(resolveOpenAICompatRoute("cohere", "command-a-03-2025")).toBe("chat");
			expect(resolveOpenAICompatRoute("deepinfra", "meta-llama/Meta-Llama-3.1-8B-Instruct")).toBe("chat");
			expect(resolveOpenAICompatRoute("friendli", "meta-llama-3.1-8b-instruct")).toBe("chat");
			expect(resolveOpenAICompatRoute("gmicloud", "Qwen/Qwen3-235B-A22B-Thinking-2507")).toBe("chat");
			expect(resolveOpenAICompatRoute("deepseek", "deepseek-v4-flash")).toBe("responses");
			expect(resolveOpenAICompatRoute("deepseek", "deepseek-v4.1-flash-expires-on-0910")).toBe("responses");
			expect(resolveOpenAICompatRoute("deepseek", "deepseek-v4-pro")).toBe("responses");
			expect(resolveOpenAICompatRoute("deepseek", "deepseek-v4-flash-vision-exp")).toBe("responses");
			expect(resolveOpenAICompatRoute("deepseek", "deepseek-chat")).toBe("chat");
			expect(resolveOpenAICompatRoute("deepseek", "deepseek-reasoner")).toBe("chat");
			expect(resolveOpenAICompatRoute("tensorix", "z-ai/glm-5")).toBe("chat");
				expect(resolveOpenAICompatRoute("ionrouter", "qwen3.5-122b-a10b")).toBe("chat");
				expect(resolveOpenAICompatRoute("longcat", "LongCat-Flash-Chat")).toBe("chat");
				expect(resolveOpenAICompatRoute("nebius-token-factory", "nvidia/nemotron-3-super-120b-a12b")).toBe("chat");
				expect(resolveOpenAICompatRoute("nebius-token-factory-eu-north-1", "nvidia/nemotron-3-super-120b-a12b")).toBe("chat");
				expect(resolveOpenAICompatRoute("nebius-token-factory-us-central-1", "nvidia/nemotron-3-super-120b-a12b")).toBe("chat");
				expect(resolveOpenAICompatRoute("nebius-token-factory", "Qwen/Qwen3-32B")).toBe("responses");
				expect(resolveOpenAICompatRoute("nebius-token-factory", "deepseek-ai/DeepSeek-V4-Flash-0731")).toBe("responses");
				expect(resolveOpenAICompatRoute("nebius-token-factory-fast", "Qwen/Qwen3-32B-fast")).toBe("responses");
				expect(resolveOpenAICompatRoute("nebius-token-factory-eu-north-1", "Qwen/Qwen3-32B")).toBe("responses");
				expect(resolveOpenAICompatRoute("nebius-token-factory-us-central-1", "moonshotai/Kimi-K2.7-Code")).toBe("chat");
			expect(resolveOpenAICompatRoute("minimax", "minimax-m2")).toBe("chat");
		expect(resolveOpenAICompatRoute("alibaba-cloud", "qwen3.5-plus")).toBe("responses");
		expect(resolveOpenAICompatRoute("z-ai", "glm-4.6")).toBe("chat");
		expect(resolveOpenAICompatRoute("zai", "glm-4.6")).toBe("chat");
		expect(resolveOpenAICompatRoute("xiaomi", "mimo-v2.5-pro")).toBe("responses");
		expect(resolveOpenAICompatRoute("mistral", "mistral-large-latest")).toBe("chat");
		expect(resolveOpenAICompatRoute("mistral-eu", "zai-glm-5-2")).toBe("chat");
		expect(resolveOpenAICompatRoute("meta", "muse-spark-1.2")).toBe("responses");
		expect(resolveOpenAICompatRoute("moonshot-ai", "kimi-k2")).toBe("chat");
		expect(resolveOpenAICompatRoute("novitaai", "deepseek/deepseek-r1-turbo")).toBe("chat");
		expect(resolveOpenAICompatRoute("ovhcloud", "Qwen3-32B")).toBe("responses");
		expect(resolveOpenAICompatRoute("perplexity", "sonar")).toBe("chat");
		expect(resolveOpenAICompatRoute("poolside", "poolside/laguna-m.1")).toBe("chat");
		expect(resolveOpenAICompatRoute("scaleway", "llama-3.3-70b-instruct")).toBe("responses");
		expect(resolveOpenAICompatRoute("together", "meta-llama/Llama-3.3-70B-Instruct-Turbo")).toBe("chat");
		expect(resolveOpenAICompatRoute("venice", "venice-uncensored")).toBe("chat");
		expect(resolveOpenAICompatRoute("cerebras", "llama3.1-70b")).toBe("chat");
		expect(resolveOpenAICompatRoute("fireworks", "accounts/fireworks/models/llama-v3p3-70b-instruct")).toBe("responses");
		expect(resolveOpenAICompatRoute("groq", "llama-3.3-70b-versatile")).toBe("responses");
		expect(resolveOpenAICompatRoute("amazon-bedrock", "anthropic.claude-3-5-sonnet-20240620-v1:0")).toBe("responses");
		expect(resolveOpenAICompatRoute("google-vertex", "claude-sonnet-4@20250514")).toBe("chat");
	});
});

describe("openAICompatUrl", () => {
	it("routes grok-5-beta to the global api.grok.com host and leaves other xAI models on api.x.ai", () => {
		for (const providerId of ["x-ai", "spacex-ai", "xai"]) {
			expect(openAICompatUrl(providerId, "/responses", "grok-5-beta")).toBe(
				"https://api.grok.com/v1/responses",
			);
			expect(openAICompatUrl(providerId, "/responses", "x-ai/grok-5-beta")).toBe(
				"https://api.grok.com/v1/responses",
			);
			expect(openAICompatUrl(providerId, "/responses", "grok-4.7")).toBe(
				"https://api.x.ai/v1/responses",
			);
		}
	});

	it("builds Reka Chat endpoints with X-Api-Key authentication", () => {
		teardownTestRuntime();
		setupRuntimeFromEnv({ REKA_API_KEY: "test-reka-key" } as any);
		expect(openAICompatUrl("reka", "/chat/completions")).toBe(
			"https://api.reka.ai/v1/chat/completions",
		);
		expect(openAICompatHeaders("reka", "test-reka-key")).toEqual(
			expect.objectContaining({
				"X-Api-Key": "test-reka-key",
				Authorization: "Bearer test-reka-key",
			}),
		);
		expect(resolveOpenAICompatRoute("reka", "reka-flash")).toBe("chat");
	});

	it("builds SiliconFlow's Chat-only endpoint with Bearer authentication", () => {
		teardownTestRuntime();
		setupRuntimeFromEnv({ SILICONFLOW_API_KEY: "test-siliconflow-key" } as any);

		expect(openAICompatUrl("siliconflow", "/chat/completions")).toBe(
			"https://api.siliconflow.com/v1/chat/completions",
		);
		expect(openAICompatUrl("siliconflow", "/systemone")).toBe(
			"https://api.siliconflow.com/v1/systemone",
		);
		expect(openAICompatHeaders("siliconflow", "test-siliconflow-key")).toEqual(
			expect.objectContaining({ Authorization: "Bearer test-siliconflow-key" }),
		);
		expect(resolveOpenAICompatRoute("siliconflow", "Qwen/Qwen3-32B")).toBe("chat");
	});

	it("routes only StepFun step-3.7-flash through the documented Responses endpoint", () => {
		teardownTestRuntime();
		setupRuntimeFromEnv({ STEPFUN_API_KEY: "test-stepfun-key" } as any);

		expect(openAICompatUrl("stepfun", "/chat/completions")).toBe(
			"https://api.stepfun.com/v1/chat/completions",
		);
		expect(openAICompatUrl("stepfun", "/responses")).toBe(
			"https://api.stepfun.com/v1/responses",
		);
		expect(openAICompatHeaders("stepfun", "test-stepfun-key")).toEqual(
			expect.objectContaining({ Authorization: "Bearer test-stepfun-key" }),
		);
		expect(resolveOpenAICompatRoute("stepfun", "step-3.7-flash")).toBe("responses");
		expect(resolveOpenAICompatRoute("stepfun", "step-3.5-flash")).toBe("chat");
	});
	it("builds authenticated Baidu Qianfan v2 endpoints", () => {
		teardownTestRuntime();
		setupRuntimeFromEnv({ BAIDU_QIANFAN_API_KEY: "test-baidu-key" } as any);

		expect(openAICompatUrl("baidu", "/chat/completions")).toBe(
			"https://qianfan.baidubce.com/v2/chat/completions",
		);
		expect(openAICompatUrl("baidu", "/responses")).toBe(
			"https://qianfan.baidubce.com/v2/responses",
		);
		expect(openAICompatHeaders("baidu", "test-baidu-key")).toEqual(
			expect.objectContaining({ Authorization: "Bearer test-baidu-key" }),
		);
	});

	it("does not duplicate the configured prefix when base URL already includes it", () => {
		teardownTestRuntime();
		setupRuntimeFromEnv({
			OPENAI_API_KEY: "test-openai-key",
			OPENAI_BASE_URL: "https://api.openai.com/v1",
		} as any);

		expect(openAICompatUrl("openai", "/chat/completions")).toBe(
			"https://api.openai.com/v1/chat/completions",
		);
	});

	it("builds the openai-eu embeddings endpoint on the required regional domain", () => {
		teardownTestRuntime();
		setupRuntimeFromEnv({
			OPENAI_API_KEY: "test-openai-key",
		} as any);

		expect(openAICompatUrl("openai-eu", "/embeddings")).toBe(
			"https://eu.api.openai.com/v1/embeddings",
		);
	});

	it("builds the Mistral EU regional chat-completions endpoint", () => {
		teardownTestRuntime();
		setupRuntimeFromEnv({
			MISTRAL_AI_API_KEY: "test-mistral-key",
		} as any);
		const resolved = resolveOpenAICompatKey({
			providerId: "mistral-eu",
			byokMeta: [],
		} as any);
		expect(resolved.key).toBe("test-mistral-key");
		expect(resolved.source).toBe("gateway");

		expect(openAICompatUrl("mistral-eu", "/chat/completions")).toBe(
			"https://api.eu.mistral.ai/v1/chat/completions",
		);
	});

	it("uses dashscope responses prefix for alibaba-cloud responses endpoint", () => {
		teardownTestRuntime();
		setupRuntimeFromEnv({
			ALIBABA_CLOUD_API_KEY: "test-alibaba-cloud-key",
		} as any);

		expect(openAICompatUrl("alibaba-cloud", "/responses")).toBe(
			"https://dashscope-intl.aliyuncs.com/api/v2/apps/protocols/compatible-mode/v1/responses",
		);
		expect(openAICompatUrl("alibaba-cloud", "/chat/completions")).toBe(
			"https://dashscope-intl.aliyuncs.com/compatible-mode/v1/chat/completions",
		);
	});

	it("trims chat prefix from alibaba-cloud base url override when building responses url", () => {
		teardownTestRuntime();
		setupRuntimeFromEnv({
			ALIBABA_CLOUD_API_KEY: "test-alibaba-cloud-key",
			ALIBABA_BASE_URL: "https://dashscope-intl.aliyuncs.com/compatible-mode/v1",
		} as any);

		expect(openAICompatUrl("alibaba-cloud", "/responses")).toBe(
			"https://dashscope-intl.aliyuncs.com/api/v2/apps/protocols/compatible-mode/v1/responses",
		);
		expect(openAICompatUrl("alibaba-cloud", "/chat/completions")).toBe(
			"https://dashscope-intl.aliyuncs.com/compatible-mode/v1/chat/completions",
		);
	});

	it("trims responses prefix from alibaba-cloud base url override when building chat url", () => {
		teardownTestRuntime();
		setupRuntimeFromEnv({
			ALIBABA_CLOUD_API_KEY: "test-alibaba-cloud-key",
			ALIBABA_BASE_URL: "https://dashscope-intl.aliyuncs.com/api/v2/apps/protocols/compatible-mode/v1",
		} as any);

		expect(openAICompatUrl("alibaba-cloud", "/chat/completions")).toBe(
			"https://dashscope-intl.aliyuncs.com/compatible-mode/v1/chat/completions",
		);
		expect(openAICompatUrl("alibaba-cloud", "/responses")).toBe(
			"https://dashscope-intl.aliyuncs.com/api/v2/apps/protocols/compatible-mode/v1/responses",
		);
	});

	it("builds arcee chat-completions endpoint with /api/v1 prefix", () => {
		teardownTestRuntime();
		setupRuntimeFromEnv({
			ARCEE_API_KEY: "test-arcee-key",
		} as any);

		expect(openAICompatUrl("arcee", "/chat/completions")).toBe(
			"https://api.arcee.ai/api/v1/chat/completions",
		);
		expect(openAICompatUrl("arcee-ai", "/chat/completions")).toBe(
			"https://api.arcee.ai/api/v1/chat/completions",
		);
	});

	it("builds cerebras chat-completions endpoint with /v1 prefix", () => {
		teardownTestRuntime();
		setupRuntimeFromEnv({
			CEREBRAS_API_KEY: "test-cerebras-key",
		} as any);

		expect(openAICompatUrl("cerebras", "/chat/completions")).toBe(
			"https://api.cerebras.ai/v1/chat/completions",
		);
	});

	it("builds deepseek chat-completions endpoint with /v1 prefix", () => {
		teardownTestRuntime();
		setupRuntimeFromEnv({
			DEEPSEEK_API_KEY: "test-deepseek-key",
		} as any);

		expect(openAICompatUrl("deepseek", "/chat/completions")).toBe(
			"https://api.deepseek.com/v1/chat/completions",
		);
		expect(openAICompatUrl("deepseek", "/responses")).toBe(
			"https://api.deepseek.com/v1/responses",
		);
	});

	it("builds Nebius US Central 1 chat-completions endpoint", () => {
		teardownTestRuntime();
		setupRuntimeFromEnv({
			NEBIUS_API_KEY: "test-nebius-key",
		} as any);

		expect(openAICompatUrl("nebius-token-factory-us-central-1", "/chat/completions")).toBe(
			"https://api.tokenfactory.us-central1.nebius.com/v1/chat/completions",
		);
	});

	it("builds baseten chat-completions endpoint with /v1 prefix", () => {
		teardownTestRuntime();
		setupRuntimeFromEnv({
			BASETEN_API_KEY: "test-baseten-key",
		} as any);

		expect(openAICompatUrl("baseten", "/chat/completions")).toBe(
			"https://inference.baseten.co/v1/chat/completions",
		);
	});

	it("builds byteplus chat-completions endpoint with /api/v3 prefix", () => {
		teardownTestRuntime();
		setupRuntimeFromEnv({
			BYTEPLUS_API_KEY: "test-byteplus-key",
		} as any);

		expect(openAICompatUrl("byteplus", "/chat/completions")).toBe(
			"https://ark.ap-southeast.bytepluses.com/api/v3/chat/completions",
		);
		expect(openAICompatUrl("bytedance-seed", "/chat/completions")).toBe(
			"https://ark.ap-southeast.bytepluses.com/api/v3/chat/completions",
		);
	});

	it("builds Wafer and Ambient chat-completions endpoints with /v1 prefixes", () => {
		teardownTestRuntime();
		setupRuntimeFromEnv({
			WAFER_API_KEY: "test-wafer-key",
			AMBIENT_API_KEY: "test-ambient-key",
		} as any);

		expect(openAICompatUrl("wafer", "/chat/completions")).toBe(
			"https://pass.wafer.ai/v1/chat/completions",
		);
		expect(openAICompatUrl("ambient", "/chat/completions")).toBe(
			"https://api.ambient.xyz/v1/chat/completions",
		);
		expect(openAICompatUrl("ambient", "/responses")).toBe(
			"https://api.ambient.xyz/v1/responses",
		);
		expect(openAICompatHeaders("wafer", "test-wafer-key")).toEqual(
			expect.objectContaining({ Authorization: "Bearer test-wafer-key" }),
		);
		expect(openAICompatUrl("wafer-zdr", "/chat/completions")).toBe(
			"https://pass.wafer.ai/v1/chat/completions",
		);
		// Wafer applies ZDR to every request, so the legacy Wafer-ZDR header is not sent.
		expect(openAICompatHeaders("wafer-zdr", "test-wafer-key")).toMatchObject({ Authorization: "Bearer test-wafer-key" });
		expect(openAICompatHeaders("wafer-zdr", "test-wafer-key")).not.toHaveProperty("Wafer-ZDR");
		expect(openAICompatHeaders("wafer", "test-wafer-key")).not.toHaveProperty("Wafer-ZDR");
		// Wafer US is a regional offer on the same account and endpoint.
		expect(openAICompatUrl("wafer-us", "/chat/completions")).toBe("https://pass.wafer.ai/v1/chat/completions");
		expect(openAICompatHeaders("wafer-us", "test-wafer-key")).toMatchObject({ Authorization: "Bearer test-wafer-key" });
		expect(openAICompatHeaders("ambient", "test-ambient-key")).toEqual(
			expect.objectContaining({ Authorization: "Bearer test-ambient-key" }),
		);
	});

	it("builds StreamLake's endpoint-bound OpenAI-compatible chat URL", () => {
		teardownTestRuntime();
		setupRuntimeFromEnv({ STREAMLAKE_API_KEY: "test-streamlake-key" } as any);

		expect(openAICompatUrl("streamlake", "/chat/completions")).toBe(
			"https://vanchin.streamlake.ai/api/gateway/v1/endpoints/chat/completions",
		);
	});

	it("builds longcat chat-completions endpoint with /openai/v1 prefix", () => {
		teardownTestRuntime();
		setupRuntimeFromEnv({
			LONGCAT_API_KEY: "test-longcat-key",
		} as any);

		expect(openAICompatUrl("longcat", "/chat/completions")).toBe(
			"https://api.longcat.chat/openai/v1/chat/completions",
		);
	});

	it("uses Bearer Authorization for baseten", () => {
		teardownTestRuntime();
		setupRuntimeFromEnv({
			BASETEN_API_KEY: "test-baseten-key",
		} as any);

		expect(openAICompatHeaders("baseten", "test-baseten-key")).toEqual(
			expect.objectContaining({
				Authorization: "Bearer test-baseten-key",
				"Content-Type": "application/json",
			}),
		);
	});

	it("builds chutes chat-completions endpoint with /v1 prefix", () => {
		teardownTestRuntime();
		setupRuntimeFromEnv({
			CHUTES_API_KEY: "test-chutes-key",
		} as any);

		expect(openAICompatUrl("chutes", "/chat/completions")).toBe(
			"https://llm.chutes.ai/v1/chat/completions",
		);
	});

	it("builds cohere chat-completions endpoint with /compatibility/v1 prefix", () => {
		teardownTestRuntime();
		setupRuntimeFromEnv({
			COHERE_API_KEY: "test-cohere-key",
		} as any);

		expect(openAICompatUrl("cohere", "/chat/completions")).toBe(
			"https://api.cohere.ai/compatibility/v1/chat/completions",
		);
	});

	it("builds Voyage retrieval endpoints with /v1 prefix", () => {
		teardownTestRuntime();
		setupRuntimeFromEnv({
			VOYAGE_API_KEY: "test-voyage-key",
		} as any);

		expect(openAICompatUrl("voyage", "/embeddings")).toBe(
			"https://api.voyageai.com/v1/embeddings",
		);
		expect(openAICompatUrl("voyageai", "/embeddings")).toBe(
			"https://api.voyageai.com/v1/embeddings",
		);
		expect(openAICompatUrl("voyage", "/rerank")).toBe(
			"https://api.voyageai.com/v1/rerank",
		);
	});

	it("builds deepinfra chat-completions endpoint with /v1/openai prefix", () => {
		teardownTestRuntime();
		setupRuntimeFromEnv({
			DEEPINFRA_API_KEY: "test-deepinfra-key",
		} as any);

		expect(openAICompatUrl("deepinfra", "/chat/completions")).toBe(
			"https://api.deepinfra.com/v1/openai/chat/completions",
		);
	});

	it("builds friendli chat-completions endpoint with default serverless path", () => {
		teardownTestRuntime();
		setupRuntimeFromEnv({
			FRIENDLI_TOKEN: "test-friendli-key",
		} as any);

		expect(openAICompatUrl("friendli", "/chat/completions")).toBe(
			"https://api.friendli.ai/serverless/v1/chat/completions",
		);
	});

	it("uses dedicated friendli endpoint when base URL already includes /dedicated/v1", () => {
		teardownTestRuntime();
		setupRuntimeFromEnv({
			FRIENDLI_TOKEN: "test-friendli-key",
			FRIENDLI_BASE_URL: "https://api.friendli.ai/dedicated/v1",
		} as any);

		expect(openAICompatUrl("friendli", "/chat/completions")).toBe(
			"https://api.friendli.ai/dedicated/v1/chat/completions",
		);
	});

	it("adds /v1 when friendli base URL only specifies dedicated mode", () => {
		teardownTestRuntime();
		setupRuntimeFromEnv({
			FRIENDLI_TOKEN: "test-friendli-key",
			FRIENDLI_BASE_URL: "https://api.friendli.ai/dedicated",
		} as any);

		expect(openAICompatUrl("friendli", "/chat/completions")).toBe(
			"https://api.friendli.ai/dedicated/v1/chat/completions",
		);
	});

	it("builds groq chat and responses endpoints with /openai/v1 prefix", () => {
		teardownTestRuntime();
		setupRuntimeFromEnv({
			GROQ_API_KEY: "test-groq-key",
		} as any);

		expect(openAICompatUrl("groq", "/chat/completions")).toBe(
			"https://api.groq.com/openai/v1/chat/completions",
		);
		expect(openAICompatUrl("groq", "/responses")).toBe(
			"https://api.groq.com/openai/v1/responses",
		);
	});

	it("builds z-ai chat endpoint with /api/paas/v4 prefix for both aliases", () => {
		teardownTestRuntime();
		setupRuntimeFromEnv({
			ZAI_API_KEY: "test-zai-key",
		} as any);

		expect(openAICompatUrl("z-ai", "/chat/completions")).toBe(
			"https://api.z.ai/api/paas/v4/chat/completions",
		);
		expect(openAICompatUrl("zai", "/chat/completions")).toBe(
			"https://api.z.ai/api/paas/v4/chat/completions",
		);
	});

	it("builds fireworks chat and responses endpoints with /inference/v1 prefix", () => {
		teardownTestRuntime();
		setupRuntimeFromEnv({
			FIREWORKS_API_KEY: "test-fireworks-key",
		} as any);

		expect(openAICompatUrl("fireworks", "/chat/completions")).toBe(
			"https://api.fireworks.ai/inference/v1/chat/completions",
		);
		expect(openAICompatUrl("fireworks", "/responses")).toBe(
			"https://api.fireworks.ai/inference/v1/responses",
		);
	});

	it("builds gmicloud chat endpoint with /v1 prefix", () => {
		teardownTestRuntime();
		setupRuntimeFromEnv({
			GMI_API_KEY: "test-gmi-key",
		} as any);

		expect(openAICompatUrl("gmicloud", "/chat/completions")).toBe(
			"https://api.gmi-serving.com/v1/chat/completions",
		);
	});

	it("builds authenticated Inception chat endpoint with /v1 prefix", () => {
		teardownTestRuntime();
		setupRuntimeFromEnv({ INCEPTION_API_KEY: "test-inception-key" } as any);

		expect(openAICompatUrl("inception", "/chat/completions")).toBe(
			"https://api.inceptionlabs.ai/v1/chat/completions",
		);
		expect(openAICompatHeaders("inception", "test-inception-key").Authorization).toBe(
			"Bearer test-inception-key",
		);
	});

	it("builds novita chat endpoint with /openai/v1 prefix", () => {
		teardownTestRuntime();
		setupRuntimeFromEnv({
			NOVITA_API_KEY: "test-novita-key",
		} as any);

		expect(openAICompatUrl("novitaai", "/chat/completions")).toBe(
			"https://api.novita.ai/openai/v1/chat/completions",
		);
		expect(openAICompatUrl("novita", "/chat/completions")).toBe(
			"https://api.novita.ai/openai/v1/chat/completions",
		);
	});

	it("builds Perplexity's canonical Sonar and embeddings endpoints", () => {
		teardownTestRuntime();
		setupRuntimeFromEnv({
			PERPLEXITY_API_KEY: "test-perplexity-key",
		} as any);

		expect(openAICompatUrl("perplexity", "/chat/completions")).toBe(
			"https://api.perplexity.ai/v1/sonar",
		);
		expect(openAICompatUrl("perplexity", "/embeddings")).toBe(
			"https://api.perplexity.ai/v1/embeddings",
		);
	});

	it("builds Meta Model API endpoints on api.meta.ai", () => {
		teardownTestRuntime();
		setupRuntimeFromEnv({
			META_MODEL_API_KEY: "test-meta-key",
		} as any);

		expect(openAICompatUrl("meta", "/chat/completions")).toBe(
			"https://api.meta.ai/v1/chat/completions",
		);
	});

	it("builds Poolside's hosted Laguna chat-completions endpoint with /v1 prefix", () => {
		teardownTestRuntime();
		setupRuntimeFromEnv({
			POOLSIDE_API_KEY: "test-poolside-key",
		} as any);

		expect(openAICompatUrl("poolside", "/chat/completions")).toBe(
			"https://inference.poolside.ai/v1/chat/completions",
		);
	});

	it("preserves a configured Poolside base URL that already includes its full prefix", () => {
		teardownTestRuntime();
		setupRuntimeFromEnv({
			POOLSIDE_API_KEY: "test-poolside-key",
			POOLSIDE_BASE_URL: "https://poolside.example/v1",
		} as any);

		expect(openAICompatUrl("poolside", "/chat/completions")).toBe(
			"https://poolside.example/v1/chat/completions",
		);
	});

	it("builds ovhcloud chat-completions endpoint with /v1 prefix", () => {
		teardownTestRuntime();
		setupRuntimeFromEnv({
			OVH_AI_ENDPOINTS_ACCESS_TOKEN: "test-ovh-key",
		} as any);

		expect(openAICompatUrl("ovhcloud", "/chat/completions")).toBe(
			"https://oai.endpoints.kepler.ai.cloud.ovh.net/v1/chat/completions",
		);
		expect(openAICompatUrl("ovhcloud", "/embeddings")).toBe(
			"https://oai.endpoints.kepler.ai.cloud.ovh.net/v1/embeddings",
		);
		expect(openAICompatUrl("ovhcloud", "/responses")).toBe(
			"https://oai.endpoints.kepler.ai.cloud.ovh.net/v1/responses",
		);
	});

	it("builds scaleway chat-completions endpoint with /v1 prefix", () => {
		teardownTestRuntime();
		setupRuntimeFromEnv({
			SCW_SECRET_KEY: "test-scaleway-key",
		} as any);

		expect(openAICompatUrl("scaleway", "/chat/completions")).toBe(
			"https://api.scaleway.ai/v1/chat/completions",
		);
		expect(openAICompatUrl("scaleway", "/embeddings")).toBe(
			"https://api.scaleway.ai/v1/embeddings",
		);
	});

	it("builds together chat endpoint with /v1 prefix", () => {
		teardownTestRuntime();
		setupRuntimeFromEnv({
			TOGETHER_API_KEY: "test-together-key",
		} as any);

		expect(openAICompatUrl("together", "/chat/completions")).toBe(
			"https://api.together.ai/v1/chat/completions",
		);
	});

	it("builds akashml chat endpoint with /v1 prefix", () => {
		teardownTestRuntime();
		setupRuntimeFromEnv({
			AKASHML_API_KEY: "test-akashml-key",
		} as any);

		expect(openAICompatUrl("akashml", "/chat/completions")).toBe(
			"https://api.akashml.com/v1/chat/completions",
		);
	});

	it("builds ionrouter chat endpoint with /v1 prefix", () => {
		teardownTestRuntime();
		setupRuntimeFromEnv({
			IONROUTER_API_KEY: "test-ionrouter-key",
		} as any);

		expect(openAICompatUrl("ionrouter", "/chat/completions")).toBe(
			"https://api.ionrouter.io/v1/chat/completions",
		);
		expect(openAICompatUrl("ionrouter-kimi", "/chat/completions")).toBe(
			"https://kimi.ionrouter.io/v1/chat/completions",
		);
		expect(openAICompatUrl("ionrouter-minimax", "/chat/completions")).toBe(
			"https://minimax.ionrouter.io/v1/chat/completions",
		);
	});

	it("builds the documented Parasail serverless endpoint", () => {
		teardownTestRuntime();
		setupRuntimeFromEnv({ PARASAIL_API_KEY: "test-parasail-key" } as any);
		expect(openAICompatUrl("parasail", "/chat/completions")).toBe(
			"https://api.parasail.io/v1/chat/completions",
		);
		expect(resolveOpenAICompatRoute("parasail", "parasail-qwen3-32b")).toBe("chat");
	});

	it("builds the current Phala confidential inference endpoint", () => {
		teardownTestRuntime();
		setupRuntimeFromEnv({ PHALA_API_KEY: "test-phala-key" } as any);
		expect(openAICompatUrl("phala", "/chat/completions")).toBe(
			"https://inference.phala.com/v1/chat/completions",
		);
		expect(resolveOpenAICompatRoute("phala", "phala/uncensored-24b")).toBe("chat");
	});

	it("builds nebius regional chat endpoints with /v1 prefix", () => {
		teardownTestRuntime();
		setupRuntimeFromEnv({
			NEBIUS_API_KEY: "test-nebius-key",
		} as any);

		expect(openAICompatUrl("nebius-token-factory", "/chat/completions")).toBe(
			"https://api.tokenfactory.nebius.com/v1/chat/completions",
		);
		expect(openAICompatUrl("nebius-token-factory-eu-north-1", "/chat/completions")).toBe(
			"https://api.tokenfactory.nebius.com/v1/chat/completions",
		);
		expect(openAICompatUrl("nebius-token-factory-us-central-1", "/chat/completions")).toBe(
			"https://api.tokenfactory.us-central1.nebius.com/v1/chat/completions",
		);
	});

	it("uses regional Nebius base URL overrides with NEBIUS_BASE_URL fallback", () => {
		teardownTestRuntime();
		setupRuntimeFromEnv({
			NEBIUS_API_KEY: "test-nebius-key",
			NEBIUS_BASE_URL: "https://global.api.nebius.example",
			NEBIUS_EU_NORTH_1_BASE_URL: "https://eu-north-1.api.nebius.example",
			NEBIUS_US_CENTRAL_1_BASE_URL: "https://us-central-1.api.nebius.example",
		} as any);

		expect(openAICompatUrl("nebius-token-factory", "/chat/completions")).toBe(
			"https://global.api.nebius.example/v1/chat/completions",
		);
		expect(openAICompatUrl("nebius-token-factory-eu-north-1", "/chat/completions")).toBe(
			"https://eu-north-1.api.nebius.example/v1/chat/completions",
		);
		expect(openAICompatUrl("nebius-token-factory-us-central-1", "/chat/completions")).toBe(
			"https://us-central-1.api.nebius.example/v1/chat/completions",
		);
	});

	it("builds the google-vertex-eu chat-completions endpoint without a path prefix", () => {
		teardownTestRuntime();
		setupRuntimeFromEnv({
			GOOGLE_VERTEX_API_KEY: "test-google-vertex-key",
			GOOGLE_VERTEX_BASE_URL: "https://europe-west4-aiplatform.googleapis.com",
		} as any);

		expect(openAICompatUrl("google-vertex-eu", "/chat/completions")).toBe(
			"https://europe-west4-aiplatform.googleapis.com/chat/completions",
		);
	});

	it("builds venice chat and responses endpoints with /api/v1 prefix", () => {
		teardownTestRuntime();
		setupRuntimeFromEnv({
			VENICE_API_KEY: "test-venice-key",
		} as any);

		expect(openAICompatUrl("venice", "/chat/completions")).toBe(
			"https://api.venice.ai/api/v1/chat/completions",
		);
		expect(openAICompatUrl("venice", "/responses")).toBe(
			"https://api.venice.ai/api/v1/responses",
		);
	});

	it("uses VENICE_BASE_URL override for venice endpoints", () => {
		teardownTestRuntime();
		setupRuntimeFromEnv({
			VENICE_API_KEY: "test-venice-key",
			VENICE_BASE_URL: "https://api.venice.example",
		} as any);

		expect(openAICompatUrl("venice", "/chat/completions")).toBe(
			"https://api.venice.example/api/v1/chat/completions",
		);
	});

	it("builds weights-and-biases chat endpoint with /v1 prefix", () => {
		teardownTestRuntime();
		setupRuntimeFromEnv({
			WEIGHTSANDBIASES_API_KEY: "test-wandb-key",
		} as any);

		expect(openAICompatUrl("weights-and-biases", "/chat/completions")).toBe(
			"https://api.inference.wandb.ai/v1/chat/completions",
		);
	});
});

describe("resolveOpenAICompatKey", () => {
	it("uses WEIGHTSANDBIASES_API_KEY for weights-and-biases", () => {
		teardownTestRuntime();
		setupRuntimeFromEnv({
			WEIGHTSANDBIASES_API_KEY: "test-wandb-key",
		} as any);

		const resolved = resolveOpenAICompatKey({
			providerId: "weights-and-biases",
			byokMeta: [],
		} as any);

		expect(resolved.key).toBe("test-wandb-key");
		expect(resolved.source).toBe("gateway");
	});

	it("accepts WANDB_API_KEY fallback for weights-and-biases", () => {
		teardownTestRuntime();
		setupRuntimeFromEnv({
			WANDB_API_KEY: "test-wandb-key-fallback",
		} as any);

		const resolved = resolveOpenAICompatKey({
			providerId: "weights-and-biases",
			byokMeta: [],
		} as any);

		expect(resolved.key).toBe("test-wandb-key-fallback");
		expect(resolved.source).toBe("gateway");
	});

	it("prefers WEIGHTSANDBIASES_API_KEY over WANDB_API_KEY for weights-and-biases", () => {
		teardownTestRuntime();
		setupRuntimeFromEnv({
			WEIGHTSANDBIASES_API_KEY: "test-wandb-key-primary",
			WANDB_API_KEY: "test-wandb-key-fallback",
		} as any);

		const resolved = resolveOpenAICompatKey({
			providerId: "weights-and-biases",
			byokMeta: [],
		} as any);

		expect(resolved.key).toBe("test-wandb-key-primary");
		expect(resolved.source).toBe("gateway");
	});

	it("uses ALIBABA_CLOUD_API_KEY for alibaba-cloud", () => {
		teardownTestRuntime();
		setupRuntimeFromEnv({
			ALIBABA_CLOUD_API_KEY: "test-alibaba-cloud-key",
		} as any);

		const resolved = resolveOpenAICompatKey({
			providerId: "alibaba-cloud",
			byokMeta: [],
		} as any);

		expect(resolved.key).toBe("test-alibaba-cloud-key");
		expect(resolved.source).toBe("gateway");
	});

	it("accepts the official DASHSCOPE_API_KEY for every Alibaba alias", () => {
		teardownTestRuntime();
		setupRuntimeFromEnv({ DASHSCOPE_API_KEY: "test-dashscope-key" } as any);
		for (const providerId of ["alibaba-cloud", "alibaba", "qwen"]) {
			expect(resolveOpenAICompatKey({ providerId, byokMeta: [] } as any).key).toBe("test-dashscope-key");
		}
	});

	it("uses VOYAGE_API_KEY for voyage and voyageai", () => {
		teardownTestRuntime();
		setupRuntimeFromEnv({
			VOYAGE_API_KEY: "test-voyage-key",
		} as any);

		const voyageResolved = resolveOpenAICompatKey({
			providerId: "voyage",
			byokMeta: [],
		} as any);
		const voyageAiResolved = resolveOpenAICompatKey({
			providerId: "voyageai",
			byokMeta: [],
		} as any);

		expect(voyageResolved.key).toBe("test-voyage-key");
		expect(voyageResolved.source).toBe("gateway");
		expect(voyageAiResolved.key).toBe("test-voyage-key");
		expect(voyageAiResolved.source).toBe("gateway");
	});

	it("accepts ARCEE_AI_API_KEY for arcee-ai", () => {
		teardownTestRuntime();
		setupRuntimeFromEnv({
			ARCEE_AI_API_KEY: "test-arcee-ai-key",
		} as any);

		const resolved = resolveOpenAICompatKey({
			providerId: "arcee-ai",
			byokMeta: [],
		} as any);

		expect(resolved.key).toBe("test-arcee-ai-key");
		expect(resolved.source).toBe("gateway");
	});

	it("prefers ARCEE_AI_API_KEY over ARCEE_API_KEY for arcee-ai", () => {
		teardownTestRuntime();
		setupRuntimeFromEnv({
			ARCEE_AI_API_KEY: "test-arcee-ai-key-primary",
			ARCEE_API_KEY: "test-arcee-key-fallback",
		} as any);

		const resolved = resolveOpenAICompatKey({
			providerId: "arcee-ai",
			byokMeta: [],
		} as any);

		expect(resolved.key).toBe("test-arcee-ai-key-primary");
		expect(resolved.source).toBe("gateway");
	});

	it("accepts GMI_CLOUD_API_KEY fallback for gmicloud", () => {
		teardownTestRuntime();
		setupRuntimeFromEnv({
			GMI_CLOUD_API_KEY: "test-gmi-cloud-key",
		} as any);

		const resolved = resolveOpenAICompatKey({
			providerId: "gmicloud",
			byokMeta: [],
		} as any);

		expect(resolved.key).toBe("test-gmi-cloud-key");
		expect(resolved.source).toBe("gateway");
	});

	it("prefers GMI_API_KEY over GMI_CLOUD_API_KEY for gmicloud", () => {
		teardownTestRuntime();
		setupRuntimeFromEnv({
			GMI_API_KEY: "test-gmi-key-primary",
			GMI_CLOUD_API_KEY: "test-gmi-cloud-key-fallback",
		} as any);

		const resolved = resolveOpenAICompatKey({
			providerId: "gmicloud",
			byokMeta: [],
		} as any);

		expect(resolved.key).toBe("test-gmi-key-primary");
		expect(resolved.source).toBe("gateway");
	});

	it("uses AKASHML_API_KEY for akashml", () => {
		teardownTestRuntime();
		setupRuntimeFromEnv({
			AKASHML_API_KEY: "test-akashml-key",
		} as any);

		const resolved = resolveOpenAICompatKey({
			providerId: "akashml",
			byokMeta: [],
		} as any);

		expect(resolved.key).toBe("test-akashml-key");
		expect(resolved.source).toBe("gateway");
	});

	it("uses IONROUTER_API_KEY for ionrouter", () => {
		teardownTestRuntime();
		setupRuntimeFromEnv({
			IONROUTER_API_KEY: "test-ionrouter-key",
		} as any);

		const resolved = resolveOpenAICompatKey({
			providerId: "ionrouter",
			byokMeta: [],
		} as any);

		expect(resolved.key).toBe("test-ionrouter-key");
		expect(resolved.source).toBe("gateway");
	});

	it("uses META_MODEL_API_KEY for meta", () => {
		teardownTestRuntime();
		setupRuntimeFromEnv({
			META_MODEL_API_KEY: "test-meta-key",
		} as any);

		const resolved = resolveOpenAICompatKey({
			providerId: "meta",
			byokMeta: [],
		} as any);

		expect(resolved.key).toBe("test-meta-key");
		expect(resolved.source).toBe("gateway");
	});

	it("accepts the official MODEL_API_KEY name for meta", () => {
		teardownTestRuntime();
		setupRuntimeFromEnv({
			MODEL_API_KEY: "test-official-meta-key",
		} as any);

		const resolved = resolveOpenAICompatKey({
			providerId: "meta",
			byokMeta: [],
		} as any);

		expect(resolved.key).toBe("test-official-meta-key");
		expect(resolved.source).toBe("gateway");
	});

	it("builds tensorix chat-completions endpoint with /v1 prefix", () => {
		teardownTestRuntime();
		setupRuntimeFromEnv({
			TENSORIX_API_KEY: "test-tensorix-key",
		} as any);

		expect(openAICompatUrl("tensorix", "/chat/completions")).toBe(
			"https://api.tensorx.ai/v1/chat/completions",
		);
	});

	it("accepts NEBIUS_TOKEN_FACTORY_API_KEY fallback for Nebius providers", () => {
		teardownTestRuntime();
		setupRuntimeFromEnv({
			NEBIUS_TOKEN_FACTORY_API_KEY: "test-nebius-token-factory-key",
		} as any);

		const resolved = resolveOpenAICompatKey({
			providerId: "nebius-token-factory-eu-north-1",
			byokMeta: [],
		} as any);

		expect(resolved.key).toBe("test-nebius-token-factory-key");
		expect(resolved.source).toBe("gateway");
	});

	it("prefers NEBIUS_API_KEY over NEBIUS_TOKEN_FACTORY_API_KEY", () => {
		teardownTestRuntime();
		setupRuntimeFromEnv({
			NEBIUS_API_KEY: "test-nebius-key-primary",
			NEBIUS_TOKEN_FACTORY_API_KEY: "test-nebius-token-factory-key-fallback",
		} as any);

		const resolved = resolveOpenAICompatKey({
			providerId: "nebius-token-factory-us-central-1",
			byokMeta: [],
		} as any);

		expect(resolved.key).toBe("test-nebius-key-primary");
		expect(resolved.source).toBe("gateway");
	});

	it("uses fallback BytePlus key env aliases", () => {
		teardownTestRuntime();
		setupRuntimeFromEnv({
			ARK_API_KEY: "test-ark-key",
		} as any);

		const resolved = resolveOpenAICompatKey({
			providerId: "byteplus",
			byokMeta: [],
		} as any);

		expect(resolved.key).toBe("test-ark-key");
		expect(resolved.source).toBe("gateway");
	});
});
