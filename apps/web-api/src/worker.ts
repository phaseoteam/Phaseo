import { WorkerEntrypoint } from "cloudflare:workers";
import type { Env } from "./env";
import app from "./index";
import { recordSignInSignal, type SignInSignal } from "./security/signIn";
export { EgressBatch } from "./data/egressBatch";
export { SecurityAlert, ProviderPriceSchedule } from "./index";

export default class WebApi extends WorkerEntrypoint<Env> {
	fetch(request: Request) {
		return app.fetch(request, this.env, this.ctx);
	}

	scheduled(event: ScheduledController) {
		return app.scheduled(event, this.env, this.ctx);
	}

	// Only available through the website's private service binding.
	async reportSignIn(signal: SignInSignal) {
		await recordSignInSignal(this.env, signal);
	}
}
