export interface WebhookEndpointUpdateRequest {
  events?: (
    | "job.created"
    | "job.status_changed"
    | "job.progress"
    | "job.completed"
    | "job.failed"
    | "job.cancelled"
    | "job.expired"
    | "video.created"
    | "video.status_changed"
    | "video.progress"
    | "video.completed"
    | "video.failed"
    | "video.cancelled"
    | "video.expired"
    | "batch.created"
    | "batch.status_changed"
    | "batch.progress"
    | "batch.completed"
    | "batch.failed"
    | "batch.cancelled"
    | "batch.expired"
    | "response.status_changed"
    | "response.completed"
    | "response.failed"
    | "response.cancelled"
  )[];
  name?: string;
  status?: "active" | "disabled";
  url?: string;
}
