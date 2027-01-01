export interface ResponsesResponse {
  background?: boolean;
  content?: {}[];
  cost_cents?: number;
  cost_nanos?: number;
  created?: number;
  currency?: string;
  finish_reason?: string | null;
  id?: string;
  incomplete_details?: {
    reason?: string;
  } | null;
  meta?: {
    [key: string]: unknown;
  };
  model?: string;
  nativeResponseId?: string | null;
  object?: string;
  output?: {
    arguments?: string;
    call_id?: string;
    compression?: number;
    content?: (
      | {
          annotations?: {}[];
          text: string;
          type: "output_text";
        }
      | {
          text: string;
          type: "reasoning_text";
        }
      | {
          b64_json?: string;
          image_url?: {
            url?: string;
          };
          mime_type?: string;
          type: "output_image";
        }
      | {
          audio_url?: {
            url?: string;
          };
          b64_json?: string;
          format?: "wav" | "mp3" | "flac" | "m4a" | "ogg" | "pcm16" | "pcm24";
          mime_type?: string;
          type: "output_audio";
        }
    )[];
    current_time?: string;
    deadline?: string;
    encrypted_content?: string;
    end_seconds?: number;
    execution?: "server" | "client";
    frames?: {
      [key: string]: unknown;
    };
    id?: string;
    modalities?: string[];
    name?: string;
    output?:
      | string
      | {
          [key: string]: unknown;
        };
    reason?: string;
    role?: string;
    start_seconds?: number;
    status?: string;
    summary?: {
      text: string;
      type: "summary_text";
    }[];
    type?: string;
    video_id?: string;
  }[];
  output_items?: {
    arguments?: string;
    call_id?: string;
    compression?: number;
    content?: (
      | {
          annotations?: {}[];
          text: string;
          type: "output_text";
        }
      | {
          text: string;
          type: "reasoning_text";
        }
      | {
          b64_json?: string;
          image_url?: {
            url?: string;
          };
          mime_type?: string;
          type: "output_image";
        }
      | {
          audio_url?: {
            url?: string;
          };
          b64_json?: string;
          format?: "wav" | "mp3" | "flac" | "m4a" | "ogg" | "pcm16" | "pcm24";
          mime_type?: string;
          type: "output_audio";
        }
    )[];
    current_time?: string;
    deadline?: string;
    encrypted_content?: string;
    end_seconds?: number;
    execution?: "server" | "client";
    frames?: {
      [key: string]: unknown;
    };
    id?: string;
    modalities?: string[];
    name?: string;
    output?:
      | string
      | {
          [key: string]: unknown;
        };
    reason?: string;
    role?: string;
    start_seconds?: number;
    status?: string;
    summary?: {
      text: string;
      type: "summary_text";
    }[];
    type?: string;
    video_id?: string;
  }[];
  pricing_lines?: {
    [key: string]: unknown;
  }[];
  provider?: string;
  provider_id?: string;
  role?: string;
  status?:
    | "queued"
    | "in_progress"
    | "completed"
    | "failed"
    | "incomplete"
    | "cancelled";
  stop_reason?: string;
  type?: string;
  usage?: {
    completion_tokens?: number;
    cost?: number;
    cost_details?: {
      upstream_inference_cost?: number | null;
    };
    input_tokens?: number;
    input_tokens_details?: {
      cache_write_tokens?: number;
      cache_write_tokens_details?: {
        ttl_12h_tokens?: number;
        ttl_30m_tokens?: number;
      };
      cached_tokens?: number;
    };
    output_tokens?: number;
    prompt_tokens?: number;
    prompt_tokens_details?: {
      cache_write_tokens?: number;
      cache_write_tokens_details?: {
        ttl_12h_tokens?: number;
        ttl_30m_tokens?: number;
      };
      cached_tokens?: number;
    };
    server_tool_use?: {
      advisor_requests?: number;
      apply_patch_requests?: number;
      datetime_requests?: number;
      fusion_requests?: number;
      image_generation_requests?: number;
      search_models_requests?: number;
      subagent_requests?: number;
      web_fetch_requests?: number;
      web_search_requests?: number;
    };
    total_tokens?: number;
  } | null;
}
