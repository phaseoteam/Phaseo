// Opens "Confirm it's you" in the browser when the server asks for it before an action, and
// lets the action run again once the person has confirmed. StepUpDialogHost shows the dialog.
import {
	parseStepUpRequired,
	StepUpCancelledError,
	StepUpConfirmedError,
	type StepUpRequired,
} from "@/lib/stepUp/stepUpActions";

type Pending = { id: number; required: StepUpRequired; settle: (confirmed: boolean) => void };

let pending: Pending | null = null;
const listeners = new Set<() => void>();
let hosts = 0;
let nextId = 1;

function emit() {
	for (const listener of listeners) listener();
}

export function subscribeStepUpPrompt(listener: () => void): () => void {
	listeners.add(listener);
	return () => listeners.delete(listener);
}

export function currentStepUpPrompt(): Pending | null {
	return pending;
}

/** StepUpDialogHost registers while mounted; with none, a request settles as not confirmed. */
export function registerStepUpHost(): () => void {
	hosts += 1;
	return () => {
		hosts -= 1;
	};
}

/** Shows "Confirm it's you"; resolves true once confirmed, false if closed. One at a time. */
export function requestStepUp(required: StepUpRequired): Promise<boolean> {
	if (hosts === 0) return Promise.resolve(false);
	pending?.settle(false);
	return new Promise<boolean>((resolve) => {
		const entry: Pending = {
			id: nextId++,
			required,
			settle: (confirmed) => {
				if (pending === entry) {
					pending = null;
					emit();
				}
				resolve(confirmed);
			},
		};
		pending = entry;
		emit();
	});
}

function isConfirmed(error: unknown): boolean {
	return error instanceof StepUpConfirmedError || (error as { name?: unknown } | null)?.name === "StepUpConfirmedError";
}

/**
 * Runs a server function call; if it was refused for "Confirm it's you" and the person then
 * confirmed (the server-function middleware shows the dialog), runs it once more.
 */
export async function runWithStepUp<T>(call: () => Promise<T>): Promise<T> {
	try {
		return await call();
	} catch (error) {
		if (!isConfirmed(error)) throw error;
		return call();
	}
}

/**
 * fetch() for website routes that can answer 403 step_up_required: asks the person to confirm,
 * then sends the request again. Bodies must be strings (or absent) so they can be resent.
 */
export async function fetchWithStepUp(input: string, init: RequestInit = {}): Promise<Response> {
	const response = await fetch(input, init);
	if (response.status !== 403) return response;
	const required = parseStepUpRequired(await response.clone().json().catch(() => null));
	if (!required) return response;
	if (!(await requestStepUp(required))) throw new StepUpCancelledError();
	return fetch(input, init);
}
