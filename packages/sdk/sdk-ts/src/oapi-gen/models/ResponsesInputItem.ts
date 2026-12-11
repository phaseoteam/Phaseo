/**
 * Responses API input item. GPT-6.3 Astra accepts input_audio with a file_id or audio_url data URL, and input_video_reference with execution server and file_id or execution client and video_id. A video reference requires a video_read tool with matching execution.
 */
export interface ResponsesInputItem {
  audio_url?: string;
  call_id?: string;
  compression?: number;
  content?: string | {}[] | {};
  current_time?: string;
  deadline?: string;
  encrypted_content?: string;
  end_seconds?: number;
  execution?: "server" | "client";
  file_id?: string;
  format?:
    | "anthropic-claude-v1"
    | "openai-responses-v1"
    | "azure-openai-responses-v1"
    | "xai-responses-v1"
    | "google-gemini-v1"
    | "subquadratic-v1"
    | {
        sample_rate?: number;
        type?: "audio/pcm";
      };
  frames?: {
    [key: string]: unknown;
  };
  id?: string;
  modalities?: string[];
  output?:
    | string
    | {
        [key: string]: unknown;
      }
    | {
        [key: string]: unknown;
      }[];
  reason?: string;
  role?: "user" | "assistant" | "system" | "developer";
  signature?: string;
  start_seconds?: number;
  status?: string;
  summary?: {
    text: string;
    type: "summary_text";
  }[];
  type?: string;
  video_id?: string;
}
