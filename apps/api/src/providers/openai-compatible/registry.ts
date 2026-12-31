import type { OpenAICompatConfig } from "./types";
import { OPENAI_OPENAI_COMPAT_CONFIGS } from "../openai/config";
import { ALIBABA_OPENAI_COMPAT_CONFIGS } from "../alibaba/config";
import { ATLAS_CLOUD_OPENAI_COMPAT_CONFIGS } from "../atlas-cloud/config";
import { ARCEE_OPENAI_COMPAT_CONFIGS } from "../arcee/config";
import { AI21_OPENAI_COMPAT_CONFIGS } from "../ai21/config";
import { AKASHML_OPENAI_COMPAT_CONFIGS } from "../akashml/config";
import { PRIMALABS_OPENAI_COMPAT_CONFIGS } from "../primalabs/config";
import { PRIME_INTELLECT_OPENAI_COMPAT_CONFIGS } from "../prime-intellect/config";
import { TENSTORRENT_OPENAI_COMPAT_CONFIGS } from "../tenstorrent/config";
import { KT_OPENAI_COMPAT_CONFIGS } from "../kt/config";
import { DEKALLM_OPENAI_COMPAT_CONFIGS } from "../dekallm/config";
import { RIVER_OPENAI_COMPAT_CONFIGS } from "../river/config";
import { PARETO_INFERENCE_OPENAI_COMPAT_CONFIGS } from "../pareto-inference/config";
import { PEARL_RESEARCH_OPENAI_COMPAT_CONFIGS } from "../pearl-research/config";
import { ANT_DIGITAL_OPENAI_COMPAT_CONFIGS } from "../ant-digital/config";
import { NEARAI_OPENAI_COMPAT_CONFIGS } from "../nearai/config";
import { DIGITALOCEAN_OPENAI_COMPAT_CONFIGS } from "../digitalocean/config";
import { INCEPTRON_OPENAI_COMPAT_CONFIGS } from "../inceptron/config";
import { INWORLD_OPENAI_COMPAT_CONFIGS } from "../inworld/config";
import { VERDA_OPENAI_COMPAT_CONFIGS } from "../verda/config";
import { MODAL_OPENAI_COMPAT_CONFIGS } from "../modal/config";
import { LG_OPENAI_COMPAT_CONFIGS } from "../lg/config";
import { AMAZON_BEDROCK_OPENAI_COMPAT_CONFIGS } from "../amazon-bedrock/config";
import { BASETEN_OPENAI_COMPAT_CONFIGS } from "../baseten/config";
import { BYTEPLUS_OPENAI_COMPAT_CONFIGS } from "../byteplus/config";
import { CEREBRAS_OPENAI_COMPAT_CONFIGS } from "../cerebras/config";
import { CLARIFAI_OPENAI_COMPAT_CONFIGS } from "../clarifai/config";
import { CHUTES_OPENAI_COMPAT_CONFIGS } from "../chutes/config";
import { COHERE_OPENAI_COMPAT_CONFIGS } from "../cohere/config";
import { CANOPY_WAVE_OPENAI_COMPAT_CONFIGS } from "../canopy-wave/config";
import { VOYAGE_OPENAI_COMPAT_CONFIGS } from "../voyage/config";
import { DEEPINFRA_OPENAI_COMPAT_CONFIGS } from "../deepinfra/config";
import { IO_NET_OPENAI_COMPAT_CONFIGS } from "../io-net/config";
import { DEEPSEEK_OPENAI_COMPAT_CONFIGS } from "../deepseek/config";
import { REFLECTION_OPENAI_COMPAT_CONFIGS } from "../reflection/config";
import { FEATHERLESS_OPENAI_COMPAT_CONFIGS } from "../featherless/config";
import { FRIENDLI_OPENAI_COMPAT_CONFIGS } from "../friendli/config";
import { GMI_CLOUD_OPENAI_COMPAT_CONFIGS } from "../gmicloud/config";
import { GOOGLE_VERTEX_OPENAI_COMPAT_CONFIGS } from "../google-vertex/config";
import { GROQ_OPENAI_COMPAT_CONFIGS } from "../groq/config";
import { HYPERBOLIC_OPENAI_COMPAT_CONFIGS } from "../hyperbolic/config";
import { INCEPTION_OPENAI_COMPAT_CONFIGS } from "../inception/config";
import { INFERMATIC_OPENAI_COMPAT_CONFIGS } from "../infermatic/config";
import { INFLECTION_OPENAI_COMPAT_CONFIGS } from "../inflection/config";
import { IONROUTER_OPENAI_COMPAT_CONFIGS } from "../ionrouter/config";
import { MANCER_OPENAI_COMPAT_CONFIGS } from "../mancer/config";
import { MINIMAX_OPENAI_COMPAT_CONFIGS } from "../minimax/config";
import { MISTRAL_OPENAI_COMPAT_CONFIGS } from "../mistral/config";
import { MOONSHOT_OPENAI_COMPAT_CONFIGS } from "../moonshotai/config";
import { MORPH_OPENAI_COMPAT_CONFIGS } from "../morph/config";
import { MODELSCOPE_OPENAI_COMPAT_CONFIGS } from "../modelscope/config";
import { MORPHEUS_OPENAI_COMPAT_CONFIGS } from "../morpheus/config";
import { NOVITA_OPENAI_COMPAT_CONFIGS } from "../novita/config";
import { NVIDIA_OPENAI_COMPAT_CONFIGS } from "../nvidia/config";
import { MOSI_OPENAI_COMPAT_CONFIGS } from "../mosi/config";
import { STEPFUN_OPENAI_COMPAT_CONFIGS } from "../stepfun/config";
import { VENICE_OPENAI_COMPAT_CONFIGS } from "../venice/config";
import { CRUSOE_OPENAI_COMPAT_CONFIGS } from "../crusoe/config";
import { PARASAIL_OPENAI_COMPAT_CONFIGS } from "../parasail/config";
import { PHALA_OPENAI_COMPAT_CONFIGS } from "../phala/config";
import { SAMBANOVA_OPENAI_COMPAT_CONFIGS } from "../sambanova/config";
import { SAKANA_OPENAI_COMPAT_CONFIGS } from "../sakana/config";
import { SAIL_RESEARCH_OPENAI_COMPAT_CONFIGS } from "../sail-research/config";
import { SCALEWAY_OPENAI_COMPAT_CONFIGS } from "../scaleway/config";
import { SILICONFLOW_OPENAI_COMPAT_CONFIGS } from "../siliconflow/config";
import { WEIGHTS_AND_BIASES_OPENAI_COMPAT_CONFIGS } from "../weights-and-biases/config";
import { TOGETHER_OPENAI_COMPAT_CONFIGS } from "../together/config";
import { XIAOMI_OPENAI_COMPAT_CONFIGS } from "../xiaomi/config";
import { GOOGLE_AI_STUDIO_OPENAI_COMPAT_CONFIGS } from "../google-ai-studio/config";
import { X_AI_OPENAI_COMPAT_CONFIGS } from "../x-ai/config";
import { FIREWORKS_OPENAI_COMPAT_CONFIGS } from "../fireworks/config";
import { PERPLEXITY_OPENAI_COMPAT_CONFIGS } from "../perplexity/config";
import { POOLSIDE_OPENAI_COMPAT_CONFIGS } from "../poolside/config";
import { NEBIUS_TOKEN_FACTORY_OPENAI_COMPAT_CONFIGS } from "../nebius-token-factory/config";
import { RELACE_OPENAI_COMPAT_CONFIGS } from "../relace/config";
import { AION_OPENAI_COMPAT_CONFIGS } from "../aion/config";
import { Z_AI_OPENAI_COMPAT_CONFIGS } from "../z-ai/config";
import { LONGCAT_OPENAI_COMPAT_CONFIGS } from "../longcat/config";
import { CLOUDFLARE_OPENAI_COMPAT_CONFIGS } from "../cloudflare/config";
import { LIQUID_AI_OPENAI_COMPAT_CONFIGS } from "../liquid-ai/config";
import { TENSORIX_OPENAI_COMPAT_CONFIGS } from "../tensorix/config";
import { OVHCLOUD_OPENAI_COMPAT_CONFIGS } from "../ovhcloud/config";
import { THINKING_MACHINES_OPENAI_COMPAT_CONFIGS } from "../thinking-machines/config";
import { META_OPENAI_COMPAT_CONFIGS } from "../meta/config";
import { AVIAN_OPENAI_COMPAT_CONFIGS } from "../avian/config";
import { BAIDU_OPENAI_COMPAT_CONFIGS } from "../baidu/config";
import { DARKBLOOM_OPENAI_COMPAT_CONFIGS } from "../darkbloom/config";
import { INFERENCE_NET_OPENAI_COMPAT_CONFIGS } from "../inference-net/config";
import { DOUBLEWORD_OPENAI_COMPAT_CONFIGS } from "../doubleword/config";
import { MARA_OPENAI_COMPAT_CONFIGS } from "../mara/config";
import { REKA_OPENAI_COMPAT_CONFIGS } from "../reka/config";
import { UPSTAGE_OPENAI_COMPAT_CONFIGS } from "../upstage/config";
import { AMBIENT_OPENAI_COMPAT_CONFIGS } from "../ambient/config";
import { EMPIRIOLABS_OPENAI_COMPAT_CONFIGS } from "../empiriolabs/config";
import { SCALEDOWN_OPENAI_COMPAT_CONFIGS } from "../scaledown/config";
import { SUBQUADRATIC_OPENAI_COMPAT_CONFIGS } from "../subquadratic/config";
import { STREAMLAKE_OPENAI_COMPAT_CONFIGS } from "../streamlake/config";
import { SWITCHPOINT_OPENAI_COMPAT_CONFIGS } from "../switchpoint/config";
import { WAFER_OPENAI_COMPAT_CONFIGS } from "../wafer/config";
import { TENCENT_CLOUD_OPENAI_COMPAT_CONFIGS } from "../tencent-cloud/config";
import { PARTICLE_AI_OPENAI_COMPAT_CONFIGS } from "../particle-ai/config";
import { EXTERNAL_BYOK_CHAT_CONFIGS } from "./external-byok";
import { OPENROUTER_OPENAI_COMPAT_CONFIGS } from "../openrouter/config";

export const OPENAI_COMPAT_CONFIG = {
	...OPENAI_OPENAI_COMPAT_CONFIGS,
	...ALIBABA_OPENAI_COMPAT_CONFIGS,
	...ATLAS_CLOUD_OPENAI_COMPAT_CONFIGS,
	...ARCEE_OPENAI_COMPAT_CONFIGS,
	...AI21_OPENAI_COMPAT_CONFIGS,
	...AKASHML_OPENAI_COMPAT_CONFIGS,
	...PRIMALABS_OPENAI_COMPAT_CONFIGS,
	...PRIME_INTELLECT_OPENAI_COMPAT_CONFIGS,
	...TENSTORRENT_OPENAI_COMPAT_CONFIGS,
	...KT_OPENAI_COMPAT_CONFIGS,
	...DEKALLM_OPENAI_COMPAT_CONFIGS,
	...RIVER_OPENAI_COMPAT_CONFIGS,
	...PARETO_INFERENCE_OPENAI_COMPAT_CONFIGS,
	...PEARL_RESEARCH_OPENAI_COMPAT_CONFIGS,
	...ANT_DIGITAL_OPENAI_COMPAT_CONFIGS,
	...NEARAI_OPENAI_COMPAT_CONFIGS,
	...DIGITALOCEAN_OPENAI_COMPAT_CONFIGS,
	...INCEPTRON_OPENAI_COMPAT_CONFIGS,
	...INWORLD_OPENAI_COMPAT_CONFIGS,
	...VERDA_OPENAI_COMPAT_CONFIGS,
	...MODAL_OPENAI_COMPAT_CONFIGS,
	...LG_OPENAI_COMPAT_CONFIGS,
	...AMAZON_BEDROCK_OPENAI_COMPAT_CONFIGS,
	...BASETEN_OPENAI_COMPAT_CONFIGS,
	...BYTEPLUS_OPENAI_COMPAT_CONFIGS,
	...CEREBRAS_OPENAI_COMPAT_CONFIGS,
	...CLARIFAI_OPENAI_COMPAT_CONFIGS,
	...CHUTES_OPENAI_COMPAT_CONFIGS,
	...COHERE_OPENAI_COMPAT_CONFIGS,
	...CANOPY_WAVE_OPENAI_COMPAT_CONFIGS,
	...VOYAGE_OPENAI_COMPAT_CONFIGS,
	...DEEPINFRA_OPENAI_COMPAT_CONFIGS,
	...IO_NET_OPENAI_COMPAT_CONFIGS,
	...DEEPSEEK_OPENAI_COMPAT_CONFIGS,
	...FEATHERLESS_OPENAI_COMPAT_CONFIGS,
	...FRIENDLI_OPENAI_COMPAT_CONFIGS,
	...GMI_CLOUD_OPENAI_COMPAT_CONFIGS,
	...GOOGLE_VERTEX_OPENAI_COMPAT_CONFIGS,
	...GROQ_OPENAI_COMPAT_CONFIGS,
	...HYPERBOLIC_OPENAI_COMPAT_CONFIGS,
	...INCEPTION_OPENAI_COMPAT_CONFIGS,
	...INFERMATIC_OPENAI_COMPAT_CONFIGS,
	...INFLECTION_OPENAI_COMPAT_CONFIGS,
	...IONROUTER_OPENAI_COMPAT_CONFIGS,
	...MANCER_OPENAI_COMPAT_CONFIGS,
	...MINIMAX_OPENAI_COMPAT_CONFIGS,
	...MISTRAL_OPENAI_COMPAT_CONFIGS,
	...MOONSHOT_OPENAI_COMPAT_CONFIGS,
	...MORPH_OPENAI_COMPAT_CONFIGS,
	...MODELSCOPE_OPENAI_COMPAT_CONFIGS,
	...MORPHEUS_OPENAI_COMPAT_CONFIGS,
	...NOVITA_OPENAI_COMPAT_CONFIGS,
	...NVIDIA_OPENAI_COMPAT_CONFIGS,
	...MOSI_OPENAI_COMPAT_CONFIGS,
	...STEPFUN_OPENAI_COMPAT_CONFIGS,
	...VENICE_OPENAI_COMPAT_CONFIGS,
	...CRUSOE_OPENAI_COMPAT_CONFIGS,
	...PARASAIL_OPENAI_COMPAT_CONFIGS,
	...PHALA_OPENAI_COMPAT_CONFIGS,
	...SAMBANOVA_OPENAI_COMPAT_CONFIGS,
	...SAKANA_OPENAI_COMPAT_CONFIGS,
	...SAIL_RESEARCH_OPENAI_COMPAT_CONFIGS,
	...SCALEWAY_OPENAI_COMPAT_CONFIGS,
	...SILICONFLOW_OPENAI_COMPAT_CONFIGS,
	...WEIGHTS_AND_BIASES_OPENAI_COMPAT_CONFIGS,
	...TOGETHER_OPENAI_COMPAT_CONFIGS,
	...XIAOMI_OPENAI_COMPAT_CONFIGS,
	...GOOGLE_AI_STUDIO_OPENAI_COMPAT_CONFIGS,
	...X_AI_OPENAI_COMPAT_CONFIGS,
	...FIREWORKS_OPENAI_COMPAT_CONFIGS,
	...PERPLEXITY_OPENAI_COMPAT_CONFIGS,
	...POOLSIDE_OPENAI_COMPAT_CONFIGS,
	...NEBIUS_TOKEN_FACTORY_OPENAI_COMPAT_CONFIGS,
	...RELACE_OPENAI_COMPAT_CONFIGS,
	...AION_OPENAI_COMPAT_CONFIGS,
	...Z_AI_OPENAI_COMPAT_CONFIGS,
	...LONGCAT_OPENAI_COMPAT_CONFIGS,
	...CLOUDFLARE_OPENAI_COMPAT_CONFIGS,
	...LIQUID_AI_OPENAI_COMPAT_CONFIGS,
	...TENSORIX_OPENAI_COMPAT_CONFIGS,
	...OVHCLOUD_OPENAI_COMPAT_CONFIGS,
	...THINKING_MACHINES_OPENAI_COMPAT_CONFIGS,
	...META_OPENAI_COMPAT_CONFIGS,
	...AVIAN_OPENAI_COMPAT_CONFIGS,
	...BAIDU_OPENAI_COMPAT_CONFIGS,
	...DARKBLOOM_OPENAI_COMPAT_CONFIGS,
	...INFERENCE_NET_OPENAI_COMPAT_CONFIGS,
	...DOUBLEWORD_OPENAI_COMPAT_CONFIGS,
	...MARA_OPENAI_COMPAT_CONFIGS,
	...REKA_OPENAI_COMPAT_CONFIGS,
	...UPSTAGE_OPENAI_COMPAT_CONFIGS,
	...AMBIENT_OPENAI_COMPAT_CONFIGS,
	...EMPIRIOLABS_OPENAI_COMPAT_CONFIGS,
	...SCALEDOWN_OPENAI_COMPAT_CONFIGS,
	...SUBQUADRATIC_OPENAI_COMPAT_CONFIGS,
	...STREAMLAKE_OPENAI_COMPAT_CONFIGS,
	...SWITCHPOINT_OPENAI_COMPAT_CONFIGS,
	...WAFER_OPENAI_COMPAT_CONFIGS,
	...TENCENT_CLOUD_OPENAI_COMPAT_CONFIGS,
	...PARTICLE_AI_OPENAI_COMPAT_CONFIGS,
	...EXTERNAL_BYOK_CHAT_CONFIGS,
	// Direct TLS endpoint (audit-time verification). BYOK only, no managed key fallback.
	tinfoil: {
		providerId: "tinfoil",
		baseUrl: "https://inference.tinfoil.sh",
		pathPrefix: "/v1",
		supportsResponses: false,
	},
	...OPENROUTER_OPENAI_COMPAT_CONFIGS,
	...REFLECTION_OPENAI_COMPAT_CONFIGS,
} satisfies Record<string, OpenAICompatConfig>;
