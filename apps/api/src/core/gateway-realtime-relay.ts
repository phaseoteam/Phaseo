import type { GatewayBindings } from "@/runtime/env.types";

// Keep the gateway's existing Durable Object class name and storage. Only the
// relay isolate needs the WebSocket, voice and settlement implementations.
export class RealtimeRelayDurableObject {
	private readonly relay: Promise<import("./realtime-relay-durable-object").RealtimeRelayDurableObject>;

	constructor(state: DurableObjectState, env: GatewayBindings) {
		this.relay = import("./realtime-relay-durable-object").then(
			({ RealtimeRelayDurableObject }) => new RealtimeRelayDurableObject(state, env),
		);
	}

	async fetch(request: Request) {
		return (await this.relay).fetch(request);
	}

	async alarm() {
		return (await this.relay).alarm();
	}
}
