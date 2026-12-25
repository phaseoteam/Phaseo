export interface ThreeDJob {
  error?: string;
  expires_at?: string;
  id: string;
  model: string;
  status: "queued" | "in_progress" | "completed" | "failed" | "expired";
}
