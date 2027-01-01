import { afterEach, describe, expect, it, vi } from "vitest";
import { StepUpRequiredError, serverAction } from "@/lib/serverFn/actionMiddleware";
import { WebApiError } from "@/lib/web-api/client";
import {
	parseStepUpErrorMessage,
	parseStepUpRequired,
	StepUpCancelledError,
	StepUpConfirmedError,
	stepUpErrorMessage,
} from "@/lib/stepUp/stepUpActions";
import { currentStepUpPrompt, fetchWithStepUp, registerStepUpHost, requestStepUp, runWithStepUp } from "./stepUpPrompt";

// "Confirm it's you" before an action: the server refuses with step_up_required, the browser shows
// the dialog (StepUpDialogHost), and the action runs again once the person has confirmed.

type Middleware = (ctx: { next: () => Promise<unknown>; serverFnMeta?: { name: string } }) => Promise<unknown>;
const options = (serverAction as unknown as { options: { client: Middleware; server: Middleware } }).options;

let unregister: (() => void) | null = null;
afterEach(() => {
	currentStepUpPrompt()?.settle(false);
	unregister?.();
	unregister = null;
	vi.unstubAllGlobals();
	vi.restoreAllMocks();
});

describe("step-up refusals", () => {
	it("cross from server to browser in an error message and back", () => {
		const message = stepUpErrorMessage({ action: "api_keys", methods: ["totp"] });
		expect(parseStepUpErrorMessage(message)).toEqual({ action: "api_keys", methods: ["totp"] });
		expect(parseStepUpErrorMessage("Server action failed")).toBeNull();
	});

	it("read only known actions and methods from a response body", () => {
		expect(parseStepUpRequired({ error: "step_up_required", action: "members", methods: ["email"] })).toEqual({ action: "members", methods: ["email"] });
		expect(parseStepUpRequired({ error: "step_up_required", action: "<script>", methods: ["sms"] })).toEqual({ action: "settings", methods: ["email"] });
		expect(parseStepUpRequired({ error: "forbidden" })).toBeNull();
	});

	it("leave the server as a recognisable message instead of the generic one", async () => {
		const fromApi = new WebApiError("/api/account/settings/keys", 403, "Confirm", undefined, "step_up_required");
		fromApi.stepUp = { action: "api_keys", methods: ["email"] };
		await expect(options.server({ next: async () => { throw fromApi; } })).rejects.toThrow(stepUpErrorMessage(fromApi.stepUp));
		await expect(options.server({ next: async () => { throw new StepUpRequiredError({ action: "settings", methods: ["totp"] }); } }))
			.rejects.toThrow(stepUpErrorMessage({ action: "settings", methods: ["totp"] }));
		vi.spyOn(console, "error").mockImplementation(() => {});
		await expect(options.server({ next: async () => { throw new Error("upstream detail"); } })).rejects.toThrow("Server action failed");
	});
});

describe("in the browser", () => {
	const refusal = () => Promise.reject(new Error(stepUpErrorMessage({ action: "deletions", methods: ["email"] })));

	it("shows the dialog, then runs the action again once confirmed", async () => {
		unregister = registerStepUpHost();
		const call = vi.fn().mockImplementationOnce(() => options.client({ next: refusal })).mockResolvedValueOnce("done");
		const result = runWithStepUp(call);
		await vi.waitFor(() => expect(currentStepUpPrompt()?.required).toEqual({ action: "deletions", methods: ["email"] }));
		currentStepUpPrompt()!.settle(true);
		await expect(result).resolves.toBe("done");
		expect(call).toHaveBeenCalledTimes(2);
	});

	it("doesn't run it again when the dialog is closed", async () => {
		unregister = registerStepUpHost();
		const call = vi.fn(() => options.client({ next: refusal }));
		const result = runWithStepUp(call);
		await vi.waitFor(() => expect(currentStepUpPrompt()).not.toBeNull());
		currentStepUpPrompt()!.settle(false);
		await expect(result).rejects.toBeInstanceOf(StepUpCancelledError);
		expect(call).toHaveBeenCalledTimes(1);
	});

	it("asks to try again when no dialog is on the page", async () => {
		expect(await requestStepUp({ action: "members", methods: ["email"] })).toBe(false);
		await expect(options.client({ next: refusal })).rejects.toBeInstanceOf(StepUpCancelledError);
		await expect(Promise.reject(new StepUpConfirmedError())).rejects.toThrow("Try that again");
	});

	it("resends a website request after confirming", async () => {
		unregister = registerStepUpHost();
		const fetchMock = vi.fn()
			.mockResolvedValueOnce(Response.json({ error: "step_up_required", action: "payment_methods", methods: ["totp"] }, { status: 403 }))
			.mockResolvedValueOnce(Response.json({ ok: true }));
		vi.stubGlobal("fetch", fetchMock);
		const pending = fetchWithStepUp("/api/stripe/payment-methods", { method: "DELETE", body: "{}" });
		await vi.waitFor(() => expect(currentStepUpPrompt()?.required.action).toBe("payment_methods"));
		currentStepUpPrompt()!.settle(true);
		expect((await pending).status).toBe(200);
		expect(fetchMock).toHaveBeenCalledTimes(2);
	});
});
