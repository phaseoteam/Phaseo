export interface ResponsesReasoningConfig {
  effort?:
    | "none"
    | "instant"
    | "minimal"
    | "low"
    | "medium"
    | "high"
    | "xhigh"
    | "max"
    | null;
  enabled?: boolean;
  experimental?: {
    persistent?: {
      deadline: "24h";
    };
  };
  max_tokens?: number;
  mode?: "standard" | "pro";
  summary?: "auto" | "concise" | "detailed";
}
