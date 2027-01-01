// Function middleware for the server functions that dashboard and auth forms
// call (create, update, delete and the reads that go with them).
import { isNotFound, isRedirect } from "@tanstack/react-router";
import { createMiddleware } from "@tanstack/react-start";
import { refreshServerData } from "@/lib/start/refresh";
import { requestStepUp } from "@/lib/client/stepUpPrompt";
import {
	parseStepUpErrorMessage,
	parseStepUpRequired,
	StepUpCancelledError,
	StepUpConfirmedError,
	stepUpErrorMessage,
	type StepUpRequired,
} from "@/lib/stepUp/stepUpActions";

type RouterLike = {
	navigate(options: unknown): Promise<unknown>;
	resolveRedirect(redirect: unknown): { options: unknown };
};

function getRouter(): RouterLike | undefined {
	return (globalThis as { __phaseoRouter?: RouterLike }).__phaseoRouter;
}

/** Thrown by a server function when "Confirm it's you" is needed before the action. */
export class StepUpRequiredError extends Error {
	constructor(readonly required: StepUpRequired) {
		super(stepUpErrorMessage(required));
		this.name = "StepUpRequiredError";
	}
}

function stepUpRefusal(error: unknown): StepUpRequired | null {
	if (error instanceof StepUpRequiredError) return error.required;
	// A WebApiError from the account API carries the refusal (lib/web-api/client sets stepUp).
	const fromApi = (error as { stepUp?: unknown } | null)?.stepUp;
	return fromApi ? parseStepUpRequired({ error: "step_up_required", ...(fromApi as object) }) : null;
}

/**
 * Logs unexpected errors on the server and sends the browser a generic
 * message, so upstream error text never reaches the client. `redirect()` and
 * `notFound()` pass through. Actions that need to show a reason return it.
 *
 * "Confirm it's you": when the account API (or the function) refuses an action until the person
 * confirms, the browser shows the dialog, then the call rejects with StepUpConfirmedError, which
 * runWithStepUp (lib/client/stepUpPrompt) answers by making the call again.
 */
export const serverAction = createMiddleware({ type: "function" })
	.client(async ({ next }) => {
		try {
			return await next();
		} catch (error) {
			const required = parseStepUpErrorMessage((error as { message?: unknown } | null)?.message);
			if (!required) throw error;
			throw (await requestStepUp(required)) ? new StepUpConfirmedError() : new StepUpCancelledError();
		}
	})
	.server(async ({ next, serverFnMeta }) => {
		try {
			return await next();
		} catch (error) {
			if (isRedirect(error) || isNotFound(error)) throw error;
			const stepUp = stepUpRefusal(error);
			if (stepUp) throw new Error(stepUpErrorMessage(stepUp));
			console.error(`[server-action] ${serverFnMeta?.name ?? "unknown"} failed`, error);
			throw new Error("Server action failed");
		}
	});

/**
 * A server action that changes data: once it succeeds, route loaders and
 * cached queries are read again so the page shows what was saved.
 */
export const serverMutation = createMiddleware({ type: "function" })
	.middleware([serverAction])
	.client(async ({ next }) => {
		const result = await next();
		void refreshServerData();
		return result;
	});

/** Where a redirect thrown by a server function points, as a URL the browser can load. */
export function redirectHref(error: { options: { href?: string }; headers: Headers }): string {
	const router = getRouter();
	if (!error.options.href && router) router.resolveRedirect(error);
	return error.options.href ?? error.headers.get("Location") ?? "/";
}

/**
 * A server action that signs someone in, up or out and then redirects: the
 * browser loads the destination as a full page. A client-side navigation would
 * keep the signed-out state already cached in the page (account queries stay
 * fresh for minutes), so the header kept showing "Sign in" and route guards
 * such as /settings sent the person straight back to sign-in.
 */
export const serverAuthRedirectAction = createMiddleware({ type: "function" })
	.middleware([serverAction])
	.client(async (ctx) => {
		try {
			return await ctx.next();
		} catch (error) {
			if (!isRedirect(error)) throw error;
			window.location.assign(redirectHref(error));
			// The page is unloading: keep the call pending so forms stay in their submitting state.
			return new Promise<never>(() => {});
		}
	});

/**
 * A server action that ends with `redirect()`: the browser follows it with
 * the client router (external URLs load as a full page) and the call resolves
 * to undefined instead of rejecting.
 */
export const serverRedirectAction = createMiddleware({ type: "function" })
	.middleware([serverAction])
	.client(async (ctx) => {
		try {
			return await ctx.next();
		} catch (error) {
			if (!isRedirect(error)) throw error;
			const router = getRouter();
			if (router) await router.navigate(router.resolveRedirect(error).options);
			else window.location.assign(error.options.href ?? error.headers.get("Location") ?? "/");
			const { next: _next, ...rest } = ctx;
			// Resolve the call with no result, as if the handler returned nothing.
			return { ...rest, result: undefined } as never;
		}
	});
