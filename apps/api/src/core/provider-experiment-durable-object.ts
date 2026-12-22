import { DurableObject } from "cloudflare:workers";
import type { GatewayBindings } from "@/runtime/env.types";
import { DeploymentExperiment, registeredPair, type ExperimentCommand } from "./provider-experiments";

// Available only to the gateway and the private web-api binding. No public route.
export class ProviderExperimentDurableObject extends DurableObject<GatewayBindings> {
	private experiment?: DeploymentExperiment;

	async fetch(request: Request) {
		const { provider, model, command } = await request.json<{ provider: string; model: string; command: ExperimentCommand }>();
		const pair = registeredPair(this.env.PROVIDER_EXPERIMENT_PAIRS, provider, model);
		if (!pair || !this.env.PROVIDER_EXPERIMENTS?.idFromName(JSON.stringify([provider, model])).equals(this.ctx.id)) {
			return Response.json(null);
		}
		const experiment = this.experiment ??= new DeploymentExperiment(this.ctx.storage.sql);
		const result = this.ctx.storage.transactionSync(() => experiment.handle(pair, command));
		if (command.action === "start" && result && !("conflict" in result)) {
			await this.ctx.storage.setAlarm(Date.now() + 14 * 86_400_000);
		}
		return Response.json(result);
	}

	// Keep audit history but only retain scoped sample identifiers for 14 days.
	alarm() {
		const experiment = this.experiment ??= new DeploymentExperiment(this.ctx.storage.sql);
		this.ctx.storage.transactionSync(() => experiment.archive());
	}
}
