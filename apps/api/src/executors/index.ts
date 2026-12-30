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

// Text generation executors (migrated providers only)
import { executor as openaiText } from "./openai/text-generate";
import { executor as anthropicText } from "./anthropic/text-generate";
import { executor as azureText } from "./azure/text-generate";
import { executor as azureDecisions } from "./azure/decisions";
import { executor as googleAiStudioText } from "./google-ai-studio/text-generate";
import { executor as googleAiStudioDecisions } from "./google-ai-studio/decisions";
import { executor as googleAudioSpeech } from "./google/audio-speech";
import { executor as openrouterThreeD } from "./openrouter/three-d";
import { executor as googleMusic } from "./google/music-generate";
import { executor as xAiText } from "./x-ai/text-generate";
import { executor as deepseekText } from "./deepseek/text-generate";
import { executor as reflectionText } from "./reflection/text-generate";
import { executor as minimaxText } from "./minimax/text-generate";
import { executor as alibabaText } from "./alibaba/text-generate";
import { executor as qwenText } from "./qwen/text-generate";
import { executor as zAiText } from "./z-ai/text-generate";
import { executor as zaiText } from "./zai/text-generate";
import { executor as xiaomiText } from "./xiaomi/text-generate";
import { executor as mistralText } from "./mistral/text-generate";
import { executor as moonshotText } from "./moonshotai/text-generate";
import { executor as aionLabsText } from "./aion-labs/text-generate";
import { executor as amazonBedrockText } from "./amazon-bedrock/text-generate";
import { executor as googleVertexText } from "./google-vertex/text-generate";
import { executor as googleVertexVideo } from "./google-vertex/video-generate";
import { executor as googleVertexTranscription } from "./google-vertex/audio-transcription";
import { executor as googleAiStudioVideo } from "./google/video-generate";
import { executor as deepinfraText } from "./deepinfra/text-generate";
import { executor as ioNetText } from "./io-net/text-generate";
import { executor as togetherText } from "./together/text-generate";
import { executor as togetherDecisions } from "./together/decisions";
import { executor as respanDecisions } from "./respan/decisions";
import { executor as parallelDecisions } from "./parallel/decisions";
import { executor as canopyWaveText } from "./canopy-wave/text-generate";
import { executor as tensorixText } from "./tensorix/text-generate";
import { executor as basetenText } from "./baseten/text-generate";
import { executor as basetenDecisions } from "./baseten/decisions";
import { executor as baiduText } from "./baidu/text-generate";
import { executor as baiduImage } from "./baidu/image-generate";
import { executor as cerebrasText } from "./cerebras/text-generate";
import { executor as cohereText } from "./cohere/text-generate";
import { executor as fireworksText } from "./fireworks/text-generate";
import { executor as groqText } from "./groq/text-generate";
import { executor as novitaaiText } from "./novitaai/text-generate";
import { executor as novitaVideo } from "./novita/video-generate";
import { executor as novitaSpeech } from "./novita/audio-speech";
import { executor as novitaImages } from "./novita/image-generate";
import { executor as perplexityText } from "./perplexity/text-generate";
import { executor as liquidAiText } from "./liquid-ai/text-generate";
import { executor as liquidAiDecisions } from "./liquid-ai/decisions";
import { executor as naceDecisions } from "./nace/decisions";
import { executor as perplexityDecisions } from "./perplexity/decisions";
import { executor as ai21Text } from "./ai21/text-generate";
import { executor as akashmlText } from "./akashml/text-generate";
import { executor as primalabsText } from "./primalabs/text-generate";
import { executor as primeIntellectText } from "./prime-intellect/text-generate";
import { executor as tenstorrentText } from "./tenstorrent/text-generate";
import { executor as ktText } from "./kt/text-generate";
import { executor as dekallmText } from "./dekallm/text-generate";
import { executor as riverText } from "./river/text-generate";
import { executor as paretoInferenceText } from "./pareto-inference/text-generate";
import { executor as pearlResearchText } from "./pearl-research/text-generate";
import { executor as antDigitalText } from "./ant-digital/text-generate";
import { executor as nearaiText } from "./nearai/text-generate";
import { executor as digitaloceanText } from "./digitalocean/text-generate";
import { executor as inceptronText } from "./inceptron/text-generate";
import { standardChat } from "./_shared/text-generate/standard-chat";
import { executor as modalText } from "./modal/text-generate";
import { executor as assemblyaiSpeech } from "./assemblyai/audio-speech";
import { executor as assemblyaiTranscription } from "./assemblyai/audio-transcription";
import { executor as speechifySpeech } from "./speechify/audio-speech";
import { speech as inworldSpeech, transcription as inworldTranscription } from "./inworld";
import { executor as fishAudioSpeech } from "./fish-audio/audio-speech";
import { executor as fishAudioTranscription } from "./fish-audio/audio-transcription";
import { executor as lgText } from "./lg/text-generate";
import { executor as arceeText } from "./arcee/text-generate";
import { executor as alibabaCloudText } from "./alibaba-cloud/text-generate";
import { executor as alibabaImage } from "./alibaba/image-generate";
import { executor as modelscopeImage } from "./modelscope/image-generate";
import { executor as modelscopeText } from "./modelscope/text-generate";
import { executor as ovhcloudSpeech } from "./ovhcloud/audio-speech";
import { executor as ovhcloudImage } from "./ovhcloud/image-generate";
import { executor as googleTranscription } from "./google-ai-studio/audio-transcription";
import { executor as upstageOcr } from "./upstage/ocr";
import { executor as relaceRerank } from "./relace/rerank";
import { executor as atlasCloudText } from "./atlas-cloud/text-generate";
import { executor as byteplusText } from "./byteplus/text-generate";
import { executor as bytedanceSeedText } from "./bytedance-seed/text-generate";
import { executor as chutesText } from "./chutes/text-generate";
import { executor as clarifaiText } from "./clarifai/text-generate";
import { executor as cloudflareText } from "./cloudflare/text-generate";
import { executor as cloudflareDecisions } from "./cloudflare/decisions";
import { executor as cloudflareExtraction } from "./cloudflare/extraction";
import { executor as openrouterText } from "./openrouter/text-generate";
import { executor as cloudflareImage } from "./cloudflare/image-generate";
import { executor as cloudflareAudioTranscription } from "./cloudflare/audio-transcription";
import { executor as crusoeText } from "./crusoe/text-generate";
import { executor as featherlessText } from "./featherless/text-generate";
import { executor as friendliText } from "./friendli/text-generate";
import { executor as gmicloudText } from "./gmicloud/text-generate";
import { executor as gmicloudMusic } from "./gmicloud/music-generate";
import { executor as gmicloudAudioSpeech } from "./gmicloud/audio-speech";
import { executor as gmicloudImage } from "./gmicloud/image-generate";
import { executor as hyperbolicText } from "./hyperbolic/text-generate";
import { executor as inceptionText } from "./inception/text-generate";
import { executor as inceptionDecisions } from "./inception/decisions";
import { executor as infermaticText } from "./infermatic/text-generate";
import { executor as inflectionText } from "./inflection/text-generate";
import { executor as ionrouterText } from "./ionrouter/text-generate";
import { executor as longcatText } from "./longcat/text-generate";
import { executor as mancerText } from "./mancer/text-generate";
import { executor as ambientText } from "./ambient/text-generate";
import { executor as empirioLabsText } from "./empiriolabs/text-generate";
import { executor as empirioLabsDecisions } from "./empiriolabs/decisions";
import { executor as scaledownText } from "./scaledown/text-generate";
import { executor as scaledownDecisions } from "./scaledown/decisions";
import { executor as subquadraticText } from "./subquadratic/text-generate";
import { executor as subquadraticDecisions } from "./subquadratic/decisions";
import { executor as avianText } from "./avian/text-generate";
import { executor as morphText } from "./morph/text-generate";
import { executor as morphDecisions } from "./morph/decisions";
import { executor as morpheusText } from "./morpheus/text-generate";
import { executor as nebiusTokenFactoryText } from "./nebius-token-factory/text-generate";
import { executor as nebiusTokenFactoryEuText } from "./nebius-token-factory-eu-north-1/text-generate";
import { executor as nebiusTokenFactoryUsText } from "./nebius-token-factory-us-central-1/text-generate";
import { executor as nvidiaText } from "./nvidia/text-generate";
import { executor as parasailText } from "./parasail/text-generate";
import { executor as confidentialText } from "./confidential-ai/text-generate";
import { executor as phalaText } from "./phala/text-generate";
import { executor as phalaDecisions } from "./phala/decisions";
import { executor as poolsideText } from "./poolside/text-generate";
import { executor as relaceText } from "./relace/text-generate";
import { executor as sambanovaText } from "./sambanova/text-generate";
import { executor as sailResearchText } from "./sail-research/text-generate";
import { executor as siliconflowText } from "./siliconflow/text-generate";
import { executor as siliconflowDecisions } from "./siliconflow/systemone";
import { executor as stepfunText } from "./stepfun/text-generate";
import { executor as veniceText } from "./venice/text-generate";
import { executor as veniceDecisions } from "./venice/decisions";
import { executor as weightsAndBiasesText } from "./weights-and-biases/text-generate";
import { executor as metaText } from "./meta/text-generate";
import { executor as ovhcloudText } from "./ovhcloud/text-generate";
import { executor as ovhcloudModerations } from "./ovhcloud/moderations";
import { executor as sakanaText } from "./sakana/text-generate";
import { executor as scalewayText } from "./scaleway/text-generate";
import { executor as thinkingMachinesText } from "./thinking-machines/text-generate";
import { executor as darkbloomText } from "./darkbloom/text-generate";
import { executor as inferenceNetText } from "./inference-net/text-generate";
import { executor as doublewordText } from "./doubleword/text-generate";
import { executor as maraText } from "./mara/text-generate";
import { executor as rekaText } from "./reka/text-generate";
import { executor as streamlakeText } from "./streamlake/text-generate";
import { executor as switchpointText } from "./switchpoint/text-generate";
import { executor as upstageText } from "./upstage/text-generate";
import { executor as upstageDecisions } from "./upstage/systemone";
import { executor as waferText } from "./wafer/text-generate";
import { executor as tencentCloudText } from "./tencent-cloud/text-generate";
import { executor as particleAiText } from "./particle-ai/text-generate";
import { executor as privateModelText } from "./private-model/text-generate";
import { executor as typesafeDecisions } from "./typesafe/systemone";

// Embeddings executors (migrated providers only)
import { executor as openaiEmbeddings } from "./openai/embeddings";
import { executor as googleAiStudioEmbeddings } from "./google-ai-studio/embeddings";
import { executor as googleVertexEmbeddings } from "./google-vertex/embeddings";

// Moderations executors (migrated providers only)
import { executor as openaiModerations } from "./openai/moderations";
import { executor as openaiDecisions } from "./openai/decisions";
import { executor as openaiRerank } from "./openai/rerank";

import { executor as openaiVideo } from "./openai/video-generate";
import { nonTextAdapterExecutor } from "./_shared/non-text/adapter-bridge";
import { executor as blackForestLabsImage } from "./black-forest-labs/image-generate";
import { executor as blackForestLabsVideo } from "./black-forest-labs/video-generate";
import { executor as deepinfraImage } from "./deepinfra/image-generate";
import { executor as deepinfraVideo } from "./deepinfra/video-generate";

// Video generation executors
import { executor as alibabaVideo } from "./alibaba/video-generate";
import { executor as xAiVideo } from "./x-ai/video-generate";
import { executor as minimaxVideo } from "./minimax/video-generate";
import { executor as bytedanceSeedVideo } from "./bytedance-seed/video-generate";
import { executor as runwayVideo } from "./runway/video-generate";
import { executor as minimaxMusic } from "./minimax/music-generate";
import { executor as atlasCloudVideo } from "./atlascloud/video-generate";
import { executor as falVideo } from "./fal/video-generate";
import { executor as ltxVideo } from "./ltx/video-generate";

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
type ProviderCapabilityMap = Partial<Record<Capability, ProviderExecutor>>;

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
	"confidential-ai": { "text.generate": confidentialText },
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
	venice: { "text.generate": veniceText, "decisions.make": veniceDecisions },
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

export function resolveProviderExecutor(providerId: string, capability: string): ProviderExecutor | null {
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
