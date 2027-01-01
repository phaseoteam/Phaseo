export interface AnthropicMessagesResponse {
  content?: {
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
  context_management?: {
    applied_edits?: {
      [key: string]: unknown;
    }[];
  };
  id?: string;
  input_transformations?: {
    path?: string;
    reason?: string;
    type?: string;
  }[];
  model?: string;
  role?: "assistant";
  stop_details?: {
    [key: string]: unknown;
  };
  stop_reason?: string;
  stop_sequence?: string;
  type?: string;
  usage?: {
    cache_creation?: {
      ephemeral_1h_input_tokens?: number;
      ephemeral_5m_input_tokens?: number;
    };
    cache_creation_input_tokens?: number;
    cache_read_input_tokens?: number;
    cost?: number;
    cost_details?: {
      upstream_inference_cost?: number | null;
    };
    input_tokens?: number;
    output_tokens?: number;
  };
}
