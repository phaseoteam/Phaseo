import { JobFailedError, jobStatus, type JobKind, type JobSnapshot, type JobWaitOptions, pollJob, waitForJob } from "./jobs.js";

/** Keep kind/id in durable storage and recreate a handle with the resource's resume method. */
export class JobHandle<T extends JobSnapshot> {
  constructor(
    readonly kind: JobKind,
    readonly id: string,
    private readonly retrieve: (signal?: AbortSignal, timeoutMs?: number) => Promise<T>,
    private readonly wait: (options?: JobWaitOptions<T>) => Promise<T>,
    private readonly initial?: T,
    private readonly cancelRemote?: () => Promise<T>,
  ) { if (!id.trim()) throw new Error("Job ID is required"); }

  toJSON(): { kind: JobKind; id: string } { return { kind: this.kind, id: this.id }; }
  async result(options: JobWaitOptions<T> = {}): Promise<T> {
    const response = this.initial
      ? await waitForJob(this.kind, this.id, (_id, signal) => this.retrieve(signal), options, this.initial)
      : await this.wait(options);
    if (jobStatus(response) !== "completed") throw new JobFailedError(this.kind, response as never);
    return response;
  }
  cancel(): Promise<T> {
    if (!this.cancelRemote) throw new Error(`Remote cancellation is not supported for ${this.kind}`);
    return this.cancelRemote();
  }
  async *events(options: JobWaitOptions<T> = {}): AsyncGenerator<T> {
    const terminal = yield* pollJob(
      this.kind, this.id, (_id, signal, remaining) => this.retrieve(signal, remaining), options, this.initial,
    );
    yield terminal;
  }
}
