export interface WebhookEndpointListResponse {
  data: {
    createdAt?: string | null;
    createdBy?: string | null;
    deletedAt?: string | null;
    events: (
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
    hasSecret: boolean;
    id: string;
    name: string;
    status: "active" | "disabled" | "deleted";
    updatedAt?: string | null;
    url: string;
    workspaceId: string;
  }[];
  object: "list";
}
