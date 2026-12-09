/**
 * An MCP server Phaseo runs as server tools: the documented url shape, or server for a server connected in Settings > Connections (its handle, such as linear, or its connection ID).
 */
export interface MessagesMcpServer {
  allowed_tools?: string[];
  authorization_token?: string;
  connection_id?: string;
  name?: string;
  require_approval?: "never";
  server?: string;
  server_label?: string;
  server_url?: string;
  tool_configuration?: {
    allowed_tools?: string[];
    enabled?: boolean;
  };
  type?: "url";
  url?: string;
}
