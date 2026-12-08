export interface ServerToolUsage {
  advisor_requests?: number;
  apply_patch_requests?: number;
  datetime_requests?: number;
  fusion_requests?: number;
  image_generation_requests?: number;
  mcp_tool_calls?: number;
  search_models_requests?: number;
  subagent_requests?: number;
  web_fetch_requests?: number;
  web_search_requests?: number;
}
