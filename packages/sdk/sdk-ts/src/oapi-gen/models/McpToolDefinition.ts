/**
 * An MCP server whose tools Phaseo lists and runs itself, on any model. Give either connection_id (a server connected in Settings > Connections, used with its stored sign-in) or url with a name. Its tools reach the model as <name>__<tool>; Phaseo calls them and returns the final answer. On the Responses API a type mcp tool with connection_id runs the same way; with server_url it goes to providers that run MCP themselves.
 */
export interface McpToolDefinition {
  allowed_tools?: string[];
  authorization_token?: string;
  connection_id?: string;
  name?: string;
  require_approval?: "never";
  server_label?: string;
  server_url?: string;
  type: "phaseo:mcp";
  url?: string;
}
