// Purpose: Executor resolver for provider/capability combinations.
// Why: Centralizes executor lookup for the execute stage.
// How: Uses a provider->capability map to select executors.

/**
 * Provider Executor Resolver
 *
 * Executors are organized by provider first:
 *   executors/{provider_id}/{capability}/index.ts
 *
 * This keeps per-provider logic grouped together while still allowing
 * a simple capability-based lookup at runtime.
 */

import type { ProviderExecutor } from "./types";
import { normalizeProviderId } from "@/lib/config/providerAliases";

// Literal imports let Wrangler bundle each implementation without initializing it
// at startup. The module loader caches the implementation and aliases share a wrapper.
type RegisteredExecutor = ProviderExecutor & { load: () => Promise<ProviderExecutor> };

function lazyExecutor(importModule: () => Promise<{ executor: ProviderExecutor }>): RegisteredExecutor {
	let implementation: ProviderExecutor | undefined;
	const load = async () => implementation ??= (await importModule()).executor;
	const execute: ProviderExecutor = async args => (implementation ?? await load())(args);
	return Object.assign(execute, { load });
}

// Text generation executors (migrated providers only)
const openaiText = lazyExecutor(() => import("./openai/text-generate"));
const anthropicText = lazyExecutor(() => import("./anthropic/text-generate"));
const azureText = lazyExecutor(() => import("./azure/text-generate"));
const azureDecisions = lazyExecutor(() => import("./azure/decisions"));
const googleAiStudioText = lazyExecutor(() => import("./google-ai-studio/text-generate"));
const googleAiStudioDecisions = lazyExecutor(() => import("./google-ai-studio/decisions"));
const googleAudioSpeech = lazyExecutor(() => import("./google/audio-speech"));
const openrouterThreeD = lazyExecutor(() => import("./openrouter/three-d"));
const googleMusic = lazyExecutor(() => import("./google/music-generate"));
const xAiText = lazyExecutor(() => import("./x-ai/text-generate"));
const deepseekText = lazyExecutor(() => import("./deepseek/text-generate"));
const reflectionText = lazyExecutor(() => import("./reflection/text-generate"));
const minimaxText = lazyExecutor(() => import("./minimax/text-generate"));
const alibabaText = lazyExecutor(() => import("./alibaba/text-generate"));
const qwenText = lazyExecutor(() => import("./qwen/text-generate"));
const zAiText = lazyExecutor(() => import("./z-ai/text-generate"));
const zaiText = lazyExecutor(() => import("./zai/text-generate"));
const xiaomiText = lazyExecutor(() => import("./xiaomi/text-generate"));
const mistralText = lazyExecutor(() => import("./mistral/text-generate"));
const moonshotText = lazyExecutor(() => import("./moonshotai/text-generate"));
const aionLabsText = lazyExecutor(() => import("./aion-labs/text-generate"));
const amazonBedrockText = lazyExecutor(() => import("./amazon-bedrock/text-generate"));
const googleVertexText = lazyExecutor(() => import("./google-vertex/text-generate"));
const googleVertexVideo = lazyExecutor(() => import("./google-vertex/video-generate"));
const googleVertexTranscription = lazyExecutor(() => import("./google-vertex/audio-transcription"));
const googleAiStudioVideo = lazyExecutor(() => import("./google/video-generate"));
const deepinfraText = lazyExecutor(() => import("./deepinfra/text-generate"));
const ioNetText = lazyExecutor(() => import("./io-net/text-generate"));
const togetherText = lazyExecutor(() => import("./together/text-generate"));
const togetherDecisions = lazyExecutor(() => import("./together/decisions"));
const respanDecisions = lazyExecutor(() => import("./respan/decisions"));
const parallelDecisions = lazyExecutor(() => import("./parallel/decisions"));
const canopyWaveText = lazyExecutor(() => import("./canopy-wave/text-generate"));
const tensorixText = lazyExecutor(() => import("./tensorix/text-generate"));
const basetenText = lazyExecutor(() => import("./baseten/text-generate"));
const basetenDecisions = lazyExecutor(() => import("./baseten/decisions"));
const baiduText = lazyExecutor(() => import("./baidu/text-generate"));
const baiduImage = lazyExecutor(() => import("./baidu/image-generate"));
const cerebrasText = lazyExecutor(() => import("./cerebras/text-generate"));
const cohereText = lazyExecutor(() => import("./cohere/text-generate"));
const fireworksText = lazyExecutor(() => import("./fireworks/text-generate"));
const groqText = lazyExecutor(() => import("./groq/text-generate"));
const novitaaiText = lazyExecutor(() => import("./novitaai/text-generate"));
const novitaVideo = lazyExecutor(() => import("./novita/video-generate"));
const novitaSpeech = lazyExecutor(() => import("./novita/audio-speech"));
const novitaImages = lazyExecutor(() => import("./novita/image-generate"));
const perplexityText = lazyExecutor(() => import("./perplexity/text-generate"));
const liquidAiText = lazyExecutor(() => import("./liquid-ai/text-generate"));
const liquidAiDecisions = lazyExecutor(() => import("./liquid-ai/decisions"));
const naceDecisions = lazyExecutor(() => import("./nace/decisions"));
const perplexityDecisions = lazyExecutor(() => import("./perplexity/decisions"));
const ai21Text = lazyExecutor(() => import("./ai21/text-generate"));
const akashmlText = lazyExecutor(() => import("./akashml/text-generate"));
const primalabsText = lazyExecutor(() => import("./primalabs/text-generate"));
const primeIntellectText = lazyExecutor(() => import("./prime-intellect/text-generate"));
const tenstorrentText = lazyExecutor(() => import("./tenstorrent/text-generate"));
const ktText = lazyExecutor(() => import("./kt/text-generate"));
const dekallmText = lazyExecutor(() => import("./dekallm/text-generate"));
const riverText = lazyExecutor(() => import("./river/text-generate"));
const paretoInferenceText = lazyExecutor(() => import("./pareto-inference/text-generate"));
const pearlResearchText = lazyExecutor(() => import("./pearl-research/text-generate"));
const antDigitalText = lazyExecutor(() => import("./ant-digital/text-generate"));
const nearaiText = lazyExecutor(() => import("./nearai/text-generate"));
const digitaloceanText = lazyExecutor(() => import("./digitalocean/text-generate"));
const inceptronText = lazyExecutor(() => import("./inceptron/text-generate"));
const standardChat = lazyExecutor(async () => ({ executor: (await import("./_shared/text-generate/standard-chat")).standardChat }));
const modalText = lazyExecutor(() => import("./modal/text-generate"));
const assemblyaiSpeech = lazyExecutor(() => import("./assemblyai/audio-speech"));
const assemblyaiTranscription = lazyExecutor(() => import("./assemblyai/audio-transcription"));
const heygenSpeech = lazyExecutor(() => import("./heygen/audio-speech"));
const speechifySpeech = lazyExecutor(() => import("./speechify/audio-speech"));
const inworldSpeech = lazyExecutor(async () => ({ executor: (await import("./inworld")).speech }));
const inworldTranscription = lazyExecutor(async () => ({ executor: (await import("./inworld")).transcription }));
const fishAudioSpeech = lazyExecutor(() => import("./fish-audio/audio-speech"));
const fishAudioTranscription = lazyExecutor(() => import("./fish-audio/audio-transcription"));
const lgText = lazyExecutor(() => import("./lg/text-generate"));
const arceeText = lazyExecutor(() => import("./arcee/text-generate"));
const alibabaCloudText = lazyExecutor(() => import("./alibaba-cloud/text-generate"));
const alibabaImage = lazyExecutor(() => import("./alibaba/image-generate"));
const modelscopeImage = lazyExecutor(() => import("./modelscope/image-generate"));
const modelscopeText = lazyExecutor(() => import("./modelscope/text-generate"));
const ovhcloudSpeech = lazyExecutor(() => import("./ovhcloud/audio-speech"));
const recraftImage = lazyExecutor(() => import("./recraft/image-generate"));
const kreaImage = lazyExecutor(() => import("./krea/image-generate"));
const ovhcloudImage = lazyExecutor(() => import("./ovhcloud/image-generate"));
const googleTranscription = lazyExecutor(() => import("./google-ai-studio/audio-transcription"));
const upstageOcr = lazyExecutor(() => import("./upstage/ocr"));
const relaceRerank = lazyExecutor(() => import("./relace/rerank"));
const atlasCloudText = lazyExecutor(() => import("./atlas-cloud/text-generate"));
const byteplusText = lazyExecutor(() => import("./byteplus/text-generate"));
const bytedanceSeedText = lazyExecutor(() => import("./bytedance-seed/text-generate"));
const chutesText = lazyExecutor(() => import("./chutes/text-generate"));
const clarifaiText = lazyExecutor(() => import("./clarifai/text-generate"));
const cloudflareText = lazyExecutor(() => import("./cloudflare/text-generate"));
const cloudflareDecisions = lazyExecutor(() => import("./cloudflare/decisions"));
const cloudflareExtraction = lazyExecutor(() => import("./cloudflare/extraction"));
const openrouterText = lazyExecutor(() => import("./openrouter/text-generate"));
const cloudflareImage = lazyExecutor(() => import("./cloudflare/image-generate"));
const cloudflareAudioTranscription = lazyExecutor(() => import("./cloudflare/audio-transcription"));
const crusoeText = lazyExecutor(() => import("./crusoe/text-generate"));
const featherlessText = lazyExecutor(() => import("./featherless/text-generate"));
const friendliText = lazyExecutor(() => import("./friendli/text-generate"));
const gmicloudText = lazyExecutor(() => import("./gmicloud/text-generate"));
const gmicloudMusic = lazyExecutor(() => import("./gmicloud/music-generate"));
const gmicloudAudioSpeech = lazyExecutor(() => import("./gmicloud/audio-speech"));
const gmicloudImage = lazyExecutor(() => import("./gmicloud/image-generate"));
const hyperbolicText = lazyExecutor(() => import("./hyperbolic/text-generate"));
const inceptionText = lazyExecutor(() => import("./inception/text-generate"));
const inceptionDecisions = lazyExecutor(() => import("./inception/decisions"));
const infermaticText = lazyExecutor(() => import("./infermatic/text-generate"));
const inflectionText = lazyExecutor(() => import("./inflection/text-generate"));
const ionrouterText = lazyExecutor(() => import("./ionrouter/text-generate"));
const longcatText = lazyExecutor(() => import("./longcat/text-generate"));
const mancerText = lazyExecutor(() => import("./mancer/text-generate"));
const ambientText = lazyExecutor(() => import("./ambient/text-generate"));
const empirioLabsText = lazyExecutor(() => import("./empiriolabs/text-generate"));
const empirioLabsDecisions = lazyExecutor(() => import("./empiriolabs/decisions"));
const scaledownText = lazyExecutor(() => import("./scaledown/text-generate"));
const scaledownDecisions = lazyExecutor(() => import("./scaledown/decisions"));
const subquadraticText = lazyExecutor(() => import("./subquadratic/text-generate"));
const subquadraticDecisions = lazyExecutor(() => import("./subquadratic/decisions"));
const avianText = lazyExecutor(() => import("./avian/text-generate"));
const morphText = lazyExecutor(() => import("./morph/text-generate"));
const morphDecisions = lazyExecutor(() => import("./morph/decisions"));
const morpheusText = lazyExecutor(() => import("./morpheus/text-generate"));
const nebiusTokenFactoryText = lazyExecutor(() => import("./nebius-token-factory/text-generate"));
const nebiusTokenFactoryEuText = lazyExecutor(() => import("./nebius-token-factory-eu-north-1/text-generate"));
const nebiusTokenFactoryUsText = lazyExecutor(() => import("./nebius-token-factory-us-central-1/text-generate"));
const nvidiaText = lazyExecutor(() => import("./nvidia/text-generate"));
const parasailText = lazyExecutor(() => import("./parasail/text-generate"));
const phalaText = lazyExecutor(() => import("./phala/text-generate"));
const phalaDecisions = lazyExecutor(() => import("./phala/decisions"));
const poolsideText = lazyExecutor(() => import("./poolside/text-generate"));
const relaceText = lazyExecutor(() => import("./relace/text-generate"));
const sambanovaText = lazyExecutor(() => import("./sambanova/text-generate"));
const sailResearchText = lazyExecutor(() => import("./sail-research/text-generate"));
const siliconflowText = lazyExecutor(() => import("./siliconflow/text-generate"));
const siliconflowDecisions = lazyExecutor(() => import("./siliconflow/systemone"));
const stepfunText = lazyExecutor(() => import("./stepfun/text-generate"));
const veniceText = lazyExecutor(() => import("./venice/text-generate"));
const veniceImage = lazyExecutor(() => import("./venice/image-generate"));
const veniceDecisions = lazyExecutor(() => import("./venice/decisions"));
const weightsAndBiasesText = lazyExecutor(() => import("./weights-and-biases/text-generate"));
const metaText = lazyExecutor(() => import("./meta/text-generate"));
const ovhcloudText = lazyExecutor(() => import("./ovhcloud/text-generate"));
const ovhcloudModerations = lazyExecutor(() => import("./ovhcloud/moderations"));
const sakanaText = lazyExecutor(() => import("./sakana/text-generate"));
const scalewayText = lazyExecutor(() => import("./scaleway/text-generate"));
const thinkingMachinesText = lazyExecutor(() => import("./thinking-machines/text-generate"));
const darkbloomText = lazyExecutor(() => import("./darkbloom/text-generate"));
const inferenceNetText = lazyExecutor(() => import("./inference-net/text-generate"));
const doublewordText = lazyExecutor(() => import("./doubleword/text-generate"));
const maraText = lazyExecutor(() => import("./mara/text-generate"));
const rekaText = lazyExecutor(() => import("./reka/text-generate"));
const streamlakeText = lazyExecutor(() => import("./streamlake/text-generate"));
const switchpointText = lazyExecutor(() => import("./switchpoint/text-generate"));
const celerisText = lazyExecutor(() => import("./celeris/text-generate"));
const upstageText = lazyExecutor(() => import("./upstage/text-generate"));
const upstageDecisions = lazyExecutor(() => import("./upstage/systemone"));
const waferText = lazyExecutor(() => import("./wafer/text-generate"));
const tencentCloudText = lazyExecutor(() => import("./tencent-cloud/text-generate"));
const particleAiText = lazyExecutor(() => import("./particle-ai/text-generate"));
const privateModelText = lazyExecutor(() => import("./private-model/text-generate"));
const typesafeDecisions = lazyExecutor(() => import("./typesafe/systemone"));

// Embeddings executors (migrated providers only)
const openaiEmbeddings = lazyExecutor(() => import("./openai/embeddings"));
const googleAiStudioEmbeddings = lazyExecutor(() => import("./google-ai-studio/embeddings"));
const googleVertexEmbeddings = lazyExecutor(() => import("./google-vertex/embeddings"));

// Moderations executors (migrated providers only)
const openaiModerations = lazyExecutor(() => import("./openai/moderations"));
const openaiDecisions = lazyExecutor(() => import("./openai/decisions"));
const openaiRerank = lazyExecutor(() => import("./openai/rerank"));

const openaiVideo = lazyExecutor(() => import("./openai/video-generate"));
const nonTextAdapterExecutor = lazyExecutor(async () => ({ executor: (await import("./_shared/non-text/adapter-bridge")).nonTextAdapterExecutor }));
const blackForestLabsImage = lazyExecutor(() => import("./black-forest-labs/image-generate"));
const blackForestLabsVideo = lazyExecutor(() => import("./black-forest-labs/video-generate"));
const deepinfraImage = lazyExecutor(() => import("./deepinfra/image-generate"));
const deepinfraVideo = lazyExecutor(() => import("./deepinfra/video-generate"));

// Video generation executors
const alibabaVideo = lazyExecutor(() => import("./alibaba/video-generate"));
const xAiVideo = lazyExecutor(() => import("./x-ai/video-generate"));
const minimaxVideo = lazyExecutor(() => import("./minimax/video-generate"));
const bytedanceSeedVideo = lazyExecutor(() => import("./bytedance-seed/video-generate"));
const runwayVideo = lazyExecutor(() => import("./runway/video-generate"));
const minimaxMusic = lazyExecutor(() => import("./minimax/music-generate"));
const atlasCloudVideo = lazyExecutor(() => import("./atlascloud/video-generate"));
const falVideo = lazyExecutor(() => import("./fal/video-generate"));
const ltxVideo = lazyExecutor(() => import("./ltx/video-generate"));

type Capability =
	| "text.generate"
	| "embeddings"
	| "moderations"
	| "rerank"
	| "decisions.make"
	| "extraction.extract"
	| "systemone"
	| "image.generate"
	| "image.edit"
	| "audio.speech"
	| "audio.transcription"
	| "audio.translations"
	| "video.generate"
	| "video.edit"
	| "ocr"
	| "parse"
	| "3d.generate"
	| "music.generate";
type ProviderCapabilityMap = Partial<Record<Capability, RegisteredExecutor>>;

const CAPABILITY_ALIASES: Record<string, Capability> = {
	"text.embed": "embeddings",
	moderation: "moderations",
	"moderations.create": "moderations",
	"text.moderate": "moderations",
	"rerank.create": "rerank",
	"text.rerank": "rerank",
	reranking: "rerank",
	"image.generations": "image.generate",
	"images.generate": "image.generate",
	"images.generations": "image.generate",
	"images.edits": "image.edit",
	"image.edits": "image.edit",
	"audio/speech": "audio.speech",
	"audio.transcribe": "audio.transcription",
	"audio.translation": "audio.translations",
	"audio.translate": "audio.translations",
	"video.generation": "video.generate",
	"video.generations": "video.generate",
	"systemone": "decisions.make",
	"system.one": "decisions.make",
	"decision.make": "decisions.make",
	"typed.decisions": "decisions.make",
};

export function normalizeCapability(capability: string): Capability {
	return CAPABILITY_ALIASES[capability] ?? (capability as Capability);
}

export const EXECUTORS_BY_PROVIDER: Record<string, ProviderCapabilityMap> = {
	"private-model": {
		"text.generate": privateModelText,
	},
	openai: {
		"text.generate": openaiText,
		"decisions.make": openaiDecisions,
		embeddings: openaiEmbeddings,
		moderations: openaiModerations,
		"image.generate": nonTextAdapterExecutor,
		"image.edit": nonTextAdapterExecutor,
		"audio.speech": nonTextAdapterExecutor,
		"audio.transcription": nonTextAdapterExecutor,
		"audio.translations": nonTextAdapterExecutor,
		"video.generate": openaiVideo,
	},
	"openai-eu": {
		"text.generate": openaiText,
		embeddings: openaiEmbeddings,
		moderations: openaiModerations,
		"image.generate": nonTextAdapterExecutor,
		"image.edit": nonTextAdapterExecutor,
		"audio.speech": nonTextAdapterExecutor,
		"audio.transcription": nonTextAdapterExecutor,
		"audio.translations": nonTextAdapterExecutor,
	},
	anthropic: {
		"text.generate": anthropicText,
	},
	"anthropic-us": {
		"text.generate": anthropicText,
	},
	"anthropic-aws": {
		"text.generate": anthropicText,
	},
	"anthropic-aws-us": {
		"text.generate": anthropicText,
	},
	ai21: {
		"text.generate": ai21Text,
	},
	lg: {
		"text.generate": lgText,
	},
	primalabs: {
		"text.generate": primalabsText,
	},
	"prime-intellect": {
		"text.generate": primeIntellectText,
	},
	tenstorrent: {
		"text.generate": tenstorrentText,
	},
	kt: {
		"text.generate": ktText,
	},
	dekallm: {
		"text.generate": dekallmText,
	},
	river: {
		"text.generate": riverText,
	},
	"pareto-inference": {
		"text.generate": paretoInferenceText,
	},
	"pearl-research": {
		"text.generate": pearlResearchText,
	},
	"ant-digital": {
		"text.generate": antDigitalText,
	},
	nearai: {
		"text.generate": nearaiText,
	},
	digitalocean: {
		"text.generate": digitaloceanText,
	},
	inceptron: {
		"text.generate": inceptronText,
	},
	modal: {
		"text.generate": modalText,
	},
	assemblyai: {
		"audio.speech": assemblyaiSpeech,
		"audio.transcription": assemblyaiTranscription,
	},
	heygen: { "audio.speech": heygenSpeech },
	speechify: {
		"audio.speech": speechifySpeech,
	},
	verda: { "text.generate": standardChat },
	inworld: { "text.generate": standardChat, "audio.speech": inworldSpeech, "audio.transcription": inworldTranscription },
	"fish-audio": {
		"audio.speech": fishAudioSpeech,
		"audio.transcription": fishAudioTranscription,
	},
	akashml: {
		"text.generate": akashmlText,
	},
	arcee: {
		"text.generate": arceeText,
	},
	"arcee-ai": {
		"text.generate": arceeText,
	},
	azure: {
		"text.generate": azureText,
		"decisions.make": azureDecisions,
		embeddings: openaiEmbeddings,
		"image.generate": nonTextAdapterExecutor,
		"image.edit": nonTextAdapterExecutor,
		"audio.speech": nonTextAdapterExecutor,
		"audio.transcription": nonTextAdapterExecutor,
		"audio.translations": nonTextAdapterExecutor,
	},
	baidu: {
		"text.generate": baiduText,
		"image.generate": baiduImage,
		embeddings: openaiEmbeddings,
		rerank: openaiRerank,
	},
	darkbloom: {
		"text.generate": darkbloomText,
	},
	"inference-net": {
		"text.generate": inferenceNetText,
	},
	doubleword: {
		"text.generate": doublewordText,
	},
	mara: {
		"text.generate": maraText,
	},
	reka: {
		"text.generate": rekaText,
	},
	streamlake: {
		"text.generate": streamlakeText,
	},
	switchpoint: {
		"text.generate": switchpointText,
	},
	upstage: {
		"text.generate": upstageText,
		"decisions.make": upstageDecisions,
		ocr: upstageOcr,
		embeddings: openaiEmbeddings,
	},
	wafer: {
		"text.generate": waferText,
	},
	"wafer-us": {
		"text.generate": waferText,
	},
	"wafer-zdr": {
		"text.generate": waferText,
	},
	"tencent-cloud": { "text.generate": tencentCloudText },
	"particle-ai": { "text.generate": particleAiText },
	"alibaba-cloud": {
		"text.generate": alibabaCloudText,
		"image.generate": alibabaImage,
		"image.edit": alibabaImage,
		embeddings: openaiEmbeddings,
		"video.generate": alibabaVideo,
	},
	"atlas-cloud": {
		"text.generate": atlasCloudText,
		"video.generate": atlasCloudVideo,
	},
	atlascloud: {
		"text.generate": atlasCloudText,
		"video.generate": atlasCloudVideo,
	},
	baseten: {
		"text.generate": basetenText,
		"decisions.make": basetenDecisions,
	},
	"bytedance-seed": {
		"text.generate": bytedanceSeedText,
		"video.generate": bytedanceSeedVideo,
		"image.generate": nonTextAdapterExecutor,
		"image.edit": nonTextAdapterExecutor,
	},
	byteplus: {
		"text.generate": byteplusText,
		"video.generate": bytedanceSeedVideo,
		"image.generate": nonTextAdapterExecutor,
		"image.edit": nonTextAdapterExecutor,
	},
	cerebras: {
		"text.generate": cerebrasText,
	},
	chutes: {
		"text.generate": chutesText,
	},
	clarifai: {
		"text.generate": clarifaiText,
	},
	cloudflare: {
		"extraction.extract": cloudflareExtraction,
		"decisions.make": cloudflareDecisions,
		"text.generate": cloudflareText,
		embeddings: openaiEmbeddings,
		"image.generate": cloudflareImage,
		"audio.transcription": cloudflareAudioTranscription,
	},
	"confidential-ai": { "text.generate": standardChat },
	"openinference": { "text.generate": standardChat },
	"decart": { "text.generate": standardChat },
	"nextbit": { "text.generate": standardChat },
	"celeris": { "text.generate": celerisText },
	"modelrun": { "text.generate": standardChat },
	"perceptron": { "text.generate": standardChat },
	"nscale": { "text.generate": standardChat },
	recraft: { "image.generate": recraftImage },
	krea: { "image.generate": kreaImage },
	"requesty": { "text.generate": standardChat },
	tinfoil: {
		"text.generate": standardChat,
		embeddings: openaiEmbeddings,
		"decisions.make": openaiDecisions,
		"audio.speech": nonTextAdapterExecutor,
		"audio.transcription": nonTextAdapterExecutor,
		"audio.translations": nonTextAdapterExecutor,
	},
	"nano-gpt": { "text.generate": standardChat },
	"fastrouter": { "text.generate": standardChat },
	"kilo": { "text.generate": standardChat },
	"vercel": { "text.generate": standardChat },
	openrouter: { "text.generate": openrouterText, "3d.generate": openrouterThreeD },
	typesafe: {
		"decisions.make": typesafeDecisions,
	},
	cohere: {
		"text.generate": cohereText,
		embeddings: openaiEmbeddings,
		rerank: openaiRerank,
		"audio.transcription": nonTextAdapterExecutor,
		parse: nonTextAdapterExecutor,
	},
	"canopy-wave": {
		"text.generate": canopyWaveText,
	},
	tensorix: {
		"text.generate": tensorixText,
		embeddings: openaiEmbeddings,
	},
	tensorx: { "text.generate": tensorixText, embeddings: openaiEmbeddings },
	crusoe: {
		"text.generate": crusoeText,
	},

	"google-ai-studio": {
		"text.generate": googleAiStudioText,
		"audio.transcription": googleTranscription,
		embeddings: googleAiStudioEmbeddings,
		"audio.speech": googleAudioSpeech,
		"image.generate": nonTextAdapterExecutor,
		"music.generate": googleMusic,
		"video.generate": googleAiStudioVideo,
		"decisions.make": googleAiStudioDecisions,
	},
	"spacex-ai": { "text.generate": xAiText, "video.generate": xAiVideo, "video.edit": xAiVideo, "image.generate": nonTextAdapterExecutor, "image.edit": nonTextAdapterExecutor, "audio.speech": nonTextAdapterExecutor, "audio.transcription": nonTextAdapterExecutor },
	"x-ai": { "text.generate": xAiText, "video.generate": xAiVideo, "video.edit": xAiVideo, "image.generate": nonTextAdapterExecutor, "image.edit": nonTextAdapterExecutor, "audio.speech": nonTextAdapterExecutor, "audio.transcription": nonTextAdapterExecutor },
	xai: { "text.generate": xAiText, "video.generate": xAiVideo, "video.edit": xAiVideo, "image.generate": nonTextAdapterExecutor, "image.edit": nonTextAdapterExecutor, "audio.speech": nonTextAdapterExecutor, "audio.transcription": nonTextAdapterExecutor },
	featherless: { "text.generate": featherlessText },
	friendli: { "text.generate": friendliText, "audio.transcription": nonTextAdapterExecutor },
	deepseek: { "text.generate": deepseekText },
	gmicloud: {
		"text.generate": gmicloudText,
		"music.generate": gmicloudMusic,
		"audio.speech": gmicloudAudioSpeech,
		"image.generate": gmicloudImage,
		"image.edit": gmicloudImage,
	},
	hyperbolic: { "text.generate": hyperbolicText },
	inception: { "text.generate": inceptionText, "decisions.make": inceptionDecisions },
	infermatic: { "text.generate": infermaticText },
	inflection: { "text.generate": inflectionText },
	ionrouter: { "text.generate": ionrouterText },
	"ionrouter-kimi": { "text.generate": ionrouterText },
	"ionrouter-minimax": { "text.generate": ionrouterText },
	longcat: { "text.generate": longcatText },
	mancer: { "text.generate": mancerText },
	ambient: { "text.generate": ambientText },
	empiriolabs: { "text.generate": empirioLabsText, "decisions.make": empirioLabsDecisions },
	scaledown: { "text.generate": scaledownText, "decisions.make": scaledownDecisions },
	subquadratic: { "text.generate": subquadraticText, "decisions.make": subquadraticDecisions },
	avian: { "text.generate": avianText },
	minimax: { "text.generate": minimaxText, "video.generate": minimaxVideo, "music.generate": minimaxMusic, "image.generate": nonTextAdapterExecutor, "image.edit": nonTextAdapterExecutor, "audio.speech": nonTextAdapterExecutor },
	"minimax-lightning": { "text.generate": minimaxText },
	alibaba: { "text.generate": alibabaText, embeddings: openaiEmbeddings, "video.generate": alibabaVideo },
	qwen: { "text.generate": qwenText, embeddings: openaiEmbeddings, "video.generate": alibabaVideo },
	modelscope: { "text.generate": modelscopeText, "image.generate": modelscopeImage, "image.edit": modelscopeImage },
	morph: { "text.generate": morphText, "decisions.make": morphDecisions },
	morpheus: { "text.generate": morpheusText, embeddings: openaiEmbeddings, "audio.speech": nonTextAdapterExecutor },
	"nebius-token-factory": { "text.generate": nebiusTokenFactoryText, embeddings: openaiEmbeddings, rerank: openaiRerank },
	"nebius-token-factory-eu-north-1": { "text.generate": nebiusTokenFactoryEuText, embeddings: openaiEmbeddings },
	"nebius-token-factory-us-central-1": { "text.generate": nebiusTokenFactoryUsText },
	nvidia: { "text.generate": nvidiaText },
	parasail: { "text.generate": parasailText, embeddings: openaiEmbeddings },
	phala: { "text.generate": phalaText, embeddings: openaiEmbeddings, "decisions.make": phalaDecisions },
	poolside: { "text.generate": poolsideText },
	runway: { "video.generate": runwayVideo },
	runwayml: { "video.generate": runwayVideo },
	fal: { "video.generate": falVideo },
	ltx: { "video.generate": ltxVideo },
	"z-ai": { "text.generate": zAiText },
	zai: { "text.generate": zaiText },
	xiaomi: { "text.generate": xiaomiText, "audio.speech": nonTextAdapterExecutor, "audio.transcription": nonTextAdapterExecutor },
	mistral: { "text.generate": mistralText, embeddings: openaiEmbeddings, moderations: openaiModerations, "audio.speech": nonTextAdapterExecutor, ocr: nonTextAdapterExecutor, "audio.transcription": nonTextAdapterExecutor },
	"mistral-eu": { "text.generate": mistralText, embeddings: openaiEmbeddings },
	"mistral-zdr": { "text.generate": mistralText, ocr: nonTextAdapterExecutor, "audio.speech": nonTextAdapterExecutor, "audio.transcription": nonTextAdapterExecutor },
	"moonshot-ai": { "text.generate": moonshotText },
	moonshotai: { "text.generate": moonshotText },
	"moonshot-ai-turbo": { "text.generate": moonshotText },
	"moonshotai-turbo": { "text.generate": moonshotText },
	"aion-labs": { "text.generate": aionLabsText },
	aionlabs: { "text.generate": aionLabsText },
	"amazon-bedrock": { "text.generate": amazonBedrockText },
	"google-vertex": { "text.generate": googleVertexText, embeddings: googleVertexEmbeddings, "video.generate": googleVertexVideo, "audio.transcription": googleVertexTranscription },
	"google-vertex-eu": { "text.generate": googleVertexText },
	"google-vertex-us": { "text.generate": googleVertexText },
	deepinfra: {
		"text.generate": deepinfraText,
		embeddings: openaiEmbeddings,
		"image.generate": deepinfraImage,
		"image.edit": deepinfraImage,
		"video.generate": deepinfraVideo,
		"audio.speech": nonTextAdapterExecutor,
		"audio.transcription": nonTextAdapterExecutor,
	},
	"io-net": { "text.generate": ioNetText },
	fireworks: { "text.generate": fireworksText, embeddings: openaiEmbeddings, rerank: openaiRerank, "image.generate": nonTextAdapterExecutor },
	groq: {
		"text.generate": groqText,
		"audio.transcription": nonTextAdapterExecutor,
		"audio.translations": nonTextAdapterExecutor,
	},
	liquid: { "text.generate": liquidAiText, "decisions.make": liquidAiDecisions },
	"liquid-ai": { "text.generate": liquidAiText, "decisions.make": liquidAiDecisions },
	nace: { "decisions.make": naceDecisions },
	novitaai: { "text.generate": novitaaiText, embeddings: openaiEmbeddings, rerank: openaiRerank, "video.generate": novitaVideo, "audio.speech": novitaSpeech, "image.generate": novitaImages },
	novita: { "text.generate": novitaaiText, embeddings: openaiEmbeddings, rerank: openaiRerank, "video.generate": novitaVideo, "audio.speech": novitaSpeech, "image.generate": novitaImages },
	perplexity: { "text.generate": perplexityText, embeddings: openaiEmbeddings, "decisions.make": perplexityDecisions },
	relace: { "text.generate": relaceText, rerank: relaceRerank },
	sambanova: { "text.generate": sambanovaText },
	"sail-research": { "text.generate": sailResearchText },
	siliconflow: {
		"text.generate": siliconflowText,
		"decisions.make": siliconflowDecisions,
	},
	mosi: { "audio.speech": nonTextAdapterExecutor, "audio.transcription": nonTextAdapterExecutor },
	stepfun: { "text.generate": stepfunText, "audio.speech": nonTextAdapterExecutor, "audio.transcription": nonTextAdapterExecutor, "image.generate": nonTextAdapterExecutor, "image.edit": nonTextAdapterExecutor },
	together: {
		"text.generate": togetherText,
		"decisions.make": togetherDecisions,
		embeddings: openaiEmbeddings,
		"image.generate": nonTextAdapterExecutor,
		"audio.speech": nonTextAdapterExecutor,
		"audio.transcription": nonTextAdapterExecutor,
		"audio.translations": nonTextAdapterExecutor,
	},
	respan: {
		"decisions.make": respanDecisions,
	},
	parallel: {
		"decisions.make": parallelDecisions,
	},
	venice: { "text.generate": veniceText, "decisions.make": veniceDecisions, "image.generate": veniceImage, "image.edit": veniceImage },
	"venice-e2ee": { "text.generate": veniceText },
	voyage: { embeddings: openaiEmbeddings, rerank: openaiRerank },
	voyageai: { embeddings: openaiEmbeddings, rerank: openaiRerank },
	"weights-and-biases": { "text.generate": weightsAndBiasesText },
	meta: {
		"text.generate": metaText,
		"image.generate": nonTextAdapterExecutor,
		"image.edit": nonTextAdapterExecutor,
		"audio.transcription": nonTextAdapterExecutor,
		"video.generate": openaiVideo,
	},
	ovhcloud: {
		"text.generate": ovhcloudText,
		"image.generate": ovhcloudImage,
		"audio.speech": ovhcloudSpeech,
		embeddings: openaiEmbeddings,
		moderations: ovhcloudModerations,
		"audio.transcription": nonTextAdapterExecutor,
	},
	sakana: { "text.generate": sakanaText },
	scaleway: { "text.generate": scalewayText, embeddings: openaiEmbeddings, rerank: openaiRerank, "audio.transcription": nonTextAdapterExecutor },
	"thinking-machines": { "text.generate": thinkingMachinesText },
	reflection: { "text.generate": reflectionText },
	"black-forest-labs": { "image.generate": blackForestLabsImage, "image.edit": blackForestLabsImage, "video.generate": blackForestLabsVideo },
	elevenlabs: { "audio.speech": nonTextAdapterExecutor, "audio.transcription": nonTextAdapterExecutor, "music.generate": nonTextAdapterExecutor },
};

export function resolveProviderExecutor(providerId: string, capability: string): RegisteredExecutor | null {
	const normalizedCapability = normalizeCapability(capability);
	const provider = EXECUTORS_BY_PROVIDER[normalizeProviderId(providerId)];
	if (provider) {
		const executor = provider[normalizedCapability];
		if (executor) return executor;
	}
	return null;
}

// Text executors that authenticate with their own credential shapes (SDK keys, AWS
// SigV4, Google OAuth, Azure deployments, private endpoints). Every other text
// executor goes through executeOpenAIWire, which reads the managed key with
// resolveOpenAICompatKey.
const OWN_CREDENTIAL_TEXT_EXECUTORS: ReadonlySet<ProviderExecutor> = new Set([
	openaiText,
	anthropicText,
	azureText,
	googleAiStudioText,
	googleVertexText,
	amazonBedrockText,
	xAiText,
	privateModelText,
]);

/** Whether the provider's text executor reads its managed key through resolveOpenAICompatKey. */
export function textExecutorUsesOpenAICompatKey(providerId: string): boolean {
	const executor = resolveProviderExecutor(providerId, "text.generate");
	return Boolean(executor) && !OWN_CREDENTIAL_TEXT_EXECUTORS.has(executor!);
}

export function isProviderCapabilityEnabled(providerId: string, capability: string): boolean {
	const normalizedCapability = normalizeCapability(capability);
	const provider = EXECUTORS_BY_PROVIDER[normalizeProviderId(providerId)];
	if (provider?.[normalizedCapability]) return true;
	return false;
}
