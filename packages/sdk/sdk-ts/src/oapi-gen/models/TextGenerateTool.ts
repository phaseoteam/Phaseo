export type TextGenerateTool =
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
      allowed_tools?: string[];
      authorization_token?: string;
      connection_id?: string;
      name?: string;
      require_approval?: "never";
      server?: string;
      server_label?: string;
      server_url?: string;
      type: "phaseo:mcp";
      url?: string;
    };
