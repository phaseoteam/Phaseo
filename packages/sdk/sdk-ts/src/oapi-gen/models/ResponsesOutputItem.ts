/**
 * Responses API output item.
 */
export interface ResponsesOutputItem {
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
}
