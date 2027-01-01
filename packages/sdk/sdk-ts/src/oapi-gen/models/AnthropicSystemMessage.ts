export interface AnthropicSystemMessage {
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
