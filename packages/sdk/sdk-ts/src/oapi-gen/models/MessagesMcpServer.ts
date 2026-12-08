/**
 * An MCP server Phaseo runs as server tools: the documented url shape, or connection_id for a server connected in Settings > Connections.
 */
export interface MessagesMcpServer {
  allowed_tools?: string[];
  authorization_token?: string;
  connection_id?: string;
  name?: string;
  require_approval?: "never";
  server_label?: string;
  server_url?: string;
  tool_configuration?: {
    allowed_tools?: string[];
    enabled?: boolean;
  };
  type?: "url";
  url?: string;
}
