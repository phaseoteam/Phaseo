/**
 * An optional top-level field sent as `null` is treated as unset, the same as leaving it out.
 */
export interface AnthropicMessagesRequest {
  cache_control?: {
    scope?: string;
    ttl?: string;
    type?: string;
    [key: string]: unknown;
  };
  context_management?: {
    edits?: {
      type: string;
      [key: string]: unknown;
    }[];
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
  max_tokens: number;
  mcp_servers?: {
    authorization_token?: string;
    name: string;
    type: "url";
    url: string;
  }[];
  messages: (
    | {
        content:
          | string
          | {
              cache_control?: {
                scope?: string;
                ttl?: string;
                type?: string;
                [key: string]: unknown;
              };
              content?:
                | string
                | {
                    [key: string]: unknown;
                  }[]
                | {
                    [key: string]: unknown;
                  };
              data?: string;
              id?: string;
              input?: {};
              mcp_server_name?: string;
              name?: string;
              signature?: string;
              source?: {
                data?: string;
                media_type?: string;
                type?: string;
                url?: string;
              };
              text?: string;
              thinking?: string;
              tool_use_id?: string;
              tools?: {
                async?: boolean;
                description?: string;
                input_schema?: {
                  [key: string]: unknown;
                };
                name: string;
                strict?: boolean;
              }[];
              type?:
                | "text"
                | "image"
                | "tool_use"
                | "tool_result"
                | "thinking"
                | "redacted_thinking"
                | "server_tool_use"
                | "mcp_tool_listing"
                | "mcp_tool_use"
                | "mcp_tool_result"
                | "advisor_tool_result"
                | "advisor_redacted_result"
                | "code_execution_tool_result"
                | "document";
              [key: string]: unknown;
            }[];
        role: "user" | "assistant";
      }
    | {
        content:
          | string
          | (
              | {
                  cache_control?: {
                    scope?: string;
                    ttl?: string;
                    type?: string;
                    [key: string]: unknown;
                  };
                  text: string;
                  type: "text";
                }
              | {
                  tool: {
                    definition?: {
                      [key: string]: unknown;
                    };
                    name?: string;
                    type: "tool_reference" | "tool_definition";
                  };
                  type: "tool_addition" | "tool_removal";
                }
            )[];
        output_config?: {
          effort: "low" | "medium" | "high" | "xhigh" | "max";
        };
        role: "system";
      }
  )[];
  meta?: boolean;
  metadata?: {
    [key: string]: unknown;
  };
  model: string;
  models?: string[];
  output_config?: {
    effort?: "low" | "medium" | "high" | "xhigh" | "max";
    format?: {
      schema: {
        [key: string]: unknown;
      };
      type: "json_schema";
    } | null;
    task_budget?: {
      remaining?: number;
      total: number;
      type: "tokens";
    };
  };
  output_format?: {
    schema: {
      [key: string]: unknown;
    };
    type: "json_schema";
  };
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
  prompt?: {
    id: string;
    variables?: {
      [key: string]: unknown;
    };
    version?: string;
  };
  prompt_cache_key?: string | null;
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
      "none" | "minimal" | "low" | "medium" | "high" | "xhigh" | "max" | null;
    enabled?: boolean;
    max_tokens?: number;
    mode?: "standard" | "pro";
    summary?: "auto" | "concise" | "detailed";
  };
  service_tier?:
    | "standard"
    | "default"
    | "fast"
    | "ultrafast"
    | "priority"
    | "flex"
    | "batch"
    | "auto"
    | "standard_only";
  session_id?: string;
  stop_sequences?: string[];
  stream?: boolean;
  system?:
    | string
    | {
        cache_control?: {
          scope?: string;
          ttl?: string;
          type?: string;
          [key: string]: unknown;
        };
        text?: string;
        type?: "text";
      }[];
  temperature?: number;
  thinking?: {
    block_binding?: {
      prefix_mismatch_behavior: "error" | "drop_block";
    };
    budget_tokens?: number;
    display?: "summarized" | "omitted" | "titles";
    type: "adaptive" | "enabled" | "disabled" | "between_tools";
  };
  tool_choice?: {} | string;
  tools?: (
    | {
        async?: boolean;
        description?: string;
        input_schema?: {
          [key: string]: unknown;
        };
        name: string;
        strict?: boolean;
      }
    | {
        mcp_server_name?: string;
        model?: string;
        name?: string;
        tools?: {
          async?: boolean;
          description?: string;
          input_schema?: {
            [key: string]: unknown;
          };
          name: string;
          strict?: boolean;
        }[];
        type:
          | "computer_toolset_20260801"
          | "text_editor_20250728"
          | "code_execution_20260521"
          | "advisor_20260301"
          | "mcp_toolset";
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
  )[];
  top_k?: number;
  top_p?: number;
  usage?: boolean;
  user?: string;
}
