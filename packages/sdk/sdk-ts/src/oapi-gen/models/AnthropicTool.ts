export interface AnthropicTool {
  async?: boolean;
  description?: string;
  input_schema?: {
    [key: string]: unknown;
  };
  name: string;
  strict?: boolean;
}
