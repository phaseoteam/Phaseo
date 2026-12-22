export interface AnthropicMessage {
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
