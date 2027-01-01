/**
 * An optional top-level field sent as `null` is treated as unset, the same as leaving it out.
 */
export interface ResponsesRequest {
  background?: boolean;
  background_options?: {
    completion_window?: "soonest" | "2h" | "8h";
    continuation_id?: string;
  };
  cache_control?: {
    scope?: string;
    ttl?: string;
    type?: string;
    [key: string]: unknown;
  };
  debug?: {
    enabled?: boolean;
    return_upstream_request?: boolean;
    return_upstream_response?: boolean;
    trace?: boolean;
    trace_level?: "summary" | "full";
  };
  echo_upstream_request?: boolean;
  image_config?: {
    aspect_ratio?: string;
    font_inputs?: {
      font_url?: string;
      text?: string;
    }[];
    image_size?: "0.5K" | "1K" | "2K" | "4K";
    include_rai_reason?: boolean;
    reference_images?: {
      [key: string]: unknown;
    }[];
    super_resolution_references?: string[];
    [key: string]: unknown;
  };
  include?: string[];
  input:
    | string
    | {
        audio_url?: string;
        call_id?: string;
        compression?: number;
        content?: string | {}[] | {};
        current_time?: string;
        deadline?: string;
        encrypted_content?: string;
        end_seconds?: number;
        execution?: "server" | "client";
        file_id?: string;
        format?:
          | "anthropic-claude-v1"
          | "openai-responses-v1"
          | "azure-openai-responses-v1"
          | "xai-responses-v1"
          | "google-gemini-v1"
          | "subquadratic-v1"
          | {
              sample_rate?: number;
              type?: "audio/pcm";
            };
        frames?: {
          [key: string]: unknown;
        };
        id?: string;
        modalities?: string[];
        output?:
          | string
          | {
              [key: string]: unknown;
            }
          | {
              [key: string]: unknown;
            }[];
        reason?: string;
        role?: "user" | "assistant" | "system" | "developer";
        signature?: string;
        start_seconds?: number;
        status?: string;
        summary?: {
          text: string;
          type: "summary_text";
        }[];
        type?: string;
        video_id?: string;
      }[]
    | {};
  instructions?: string;
  max_output_tokens?: number;
  meta?: boolean;
  metadata?: {
    [key: string]: string;
  };
  modalities?: ("text" | "image" | "audio")[];
  model: string;
  models?: string[];
  parallel_tool_calls?: boolean;
  plugins?: (
    | {
        enabled?: boolean;
        engine?:
          | "auto"
          | "native"
          | "exa"
          | "firecrawl"
          | "parallel"
          | "perplexity"
          | "tinyfish"
          | "deepseek";
        exclude_domains?: string[];
        id: "web";
        include_domains?: string[];
        max_results?: number;
        max_uses?: number;
        mode?: string;
        search_context_size?: "low" | "medium" | "high";
      }
    | {
        allowed_domains?: string[];
        blocked_domains?: string[];
        enabled?: boolean;
        engine?:
          | "auto"
          | "native"
          | "direct"
          | "exa"
          | "firecrawl"
          | "parallel"
          | "deepseek";
        id: "web-fetch";
        max_content_tokens?: number;
        max_uses?: number;
      }
    | {
        enabled?: boolean;
        id: "response-healing";
        mode?: "safe" | "strict";
      }
  )[];
  previous_response_id?: string;
  prompt?: {
    id: string;
    variables?: {
      [key: string]: unknown;
    };
    version?: string;
  };
  prompt_cache_key?: string | null;
  prompt_cache_options?: {
    mode?: "implicit" | "explicit";
    ttl?: string;
    [key: string]: unknown;
  };
  prompt_cache_retention?: "in_memory" | "24h";
  provider?: {
    allow_fallbacks?: boolean | null;
    data_collection?: "allow" | "deny" | null;
    enforce_distillable_text?: boolean | null;
    ignore?: string[];
    include_alpha?: boolean;
    max_price?: {
      audio?: number | string;
      completion?: number | string;
      image?: number | string;
      prompt?: number | string;
      request?: number | string;
    };
    only?: string[];
    order?: string[];
    preferred_max_latency?:
      | number
      | {
          [key: string]: number;
        };
    preferred_min_throughput?:
      | number
      | {
          [key: string]: number;
        };
    quantizations?: string[] | null;
    require_parameters?: boolean | null;
    require_trusted_execution?: boolean | null;
    require_zero_data_retention?: boolean | null;
    required_data_region?: string | null;
    required_execution_region?: string | null;
    sort?:
      | string
      | {
          [key: string]: unknown;
        };
    tee?: boolean | null;
    zdr?: boolean | null;
  };
  provider_options?: {
    anthropic?: {
      cache_control?: {
        scope?: string;
        ttl?: string;
        type?: string;
        [key: string]: unknown;
      };
    };
    google?: {
      cache_control?: {
        scope?: string;
        ttl?: string;
        type?: string;
        [key: string]: unknown;
      };
      cache_ttl?: string;
      cached_content?: string;
    };
    openai?: {
      context_management?: {
        compact_threshold?: number;
        type: "compaction";
      };
      prompt_cache_options?: {
        mode?: "implicit" | "explicit";
        ttl?: string;
        [key: string]: unknown;
      };
      prompt_cache_retention?: string;
    };
    scaledown?: {
      rate?: "auto" | number;
    };
    xai?: {
      conversation_id?: string;
    };
  };
  reasoning?: {
    effort?:
      | "none"
      | "instant"
      | "minimal"
      | "low"
      | "medium"
      | "high"
      | "xhigh"
      | "max"
      | null;
    enabled?: boolean;
    experimental?: {
      persistent: {
        deadline: "24h";
      };
    };
    max_tokens?: number;
    mode?: "standard" | "pro";
    summary?: "auto" | "concise" | "detailed";
  };
  safety_identifier?: string | null;
  service_tier?:
    | "standard"
    | "default"
    | "fast"
    | "ultrafast"
    | "priority"
    | "flex"
    | "batch"
    | "auto"
    | "scale"
    | null;
  session_id?: string;
  store?: boolean;
  stream?: boolean;
  temperature?: number;
  text?: {};
  tool_choice?:
    | "auto"
    | "none"
    | "required"
    | "phaseo:datetime"
    | "phaseo:web_search"
    | "phaseo:web_fetch"
    | "phaseo:subagent"
    | "phaseo:fusion"
    | "phaseo:search_models"
    | "gateway:datetime"
    | "gateway:web_search"
    | "gateway:web_fetch"
    | {};
  tools?: (
    | {
        async?: boolean;
        cache_control?: {
          scope?: string;
          ttl?: string;
          type?: string;
          [key: string]: unknown;
        };
        function: {
          description?: string;
          name: string;
          parameters: {};
        };
        type: "function";
        [key: string]: unknown;
      }
    | {
        parameters?: {
          timezone?: string;
        };
        timezone?: string;
        type: "phaseo:datetime" | "gateway:datetime";
      }
    | {
        engine?:
          | "auto"
          | "native"
          | "exa"
          | "firecrawl"
          | "parallel"
          | "perplexity"
          | "tinyfish"
          | "deepseek";
        include_highlights?: boolean;
        include_text?: boolean;
        language?: string;
        max_results?: number;
        mode?: string;
        page?: number;
        parameters?: {
          engine?:
            | "auto"
            | "native"
            | "exa"
            | "firecrawl"
            | "parallel"
            | "perplexity"
            | "tinyfish"
            | "deepseek";
          include_highlights?: boolean;
          include_text?: boolean;
          language?: string;
          max_results?: number;
          mode?: string;
          page?: number;
        };
        type: "phaseo:web_search" | "gateway:web_search";
      }
    | {
        max_chars?: number;
        parameters?: {
          max_chars?: number;
        };
        type: "phaseo:web_fetch" | "gateway:web_fetch";
      }
    | {
        parameters?: {
          [key: string]: unknown;
        };
        type: "phaseo:subagent";
      }
    | {
        parameters?: {
          analysis_models: string[];
          model?: string;
          [key: string]: unknown;
        };
        type: "phaseo:fusion";
      }
    | {
        parameters?: {
          max_results?: number;
        };
        type: "phaseo:search_models";
      }
    | {
        filters?: {
          allowed_domains?: string[];
        };
        search_context_size?: "low" | "medium" | "high";
        type:
          | "web_search"
          | "web_search_2025_08_26"
          | "web_search_preview"
          | "web_search_preview_2025_03_11";
        user_location?: {
          [key: string]: unknown;
        };
        [key: string]: unknown;
      }
    | {
        execution: "server" | "client";
        type: "video_read";
      }
    | {
        type: "clock";
      }
  )[];
  top_p?: number;
  truncation?: "auto" | "disabled";
  usage?: boolean;
  user?: string;
  webhook?: {
    endpoint_id: string;
    events?: string[];
  };
}
