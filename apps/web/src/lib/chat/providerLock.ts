import { chatLocalStorage } from "./userStorage";

export const FAKE_PROVIDER_ID = "fake-provider";
export const defaultSimulation = { latencyMs: 120, tokensPerSecond: 20, outcome: "success" };
export type Simulation = typeof defaultSimulation;

const key = (model: string) => "fake-provider:settings:" + model;

export function simulationSettings(model: string): Simulation {
	try {
		const saved = JSON.parse(chatLocalStorage.getItem(key(model)) ?? "null");
		if (saved && Number.isInteger(saved.latencyMs) && saved.latencyMs >= 0 && saved.latencyMs <= 10000 &&
			Number.isInteger(saved.tokensPerSecond) && saved.tokensPerSecond >= 2 && saved.tokensPerSecond <= 250 &&
			["success", "limit", "error", "outage"].includes(saved.outcome)) {
			return { latencyMs: saved.latencyMs, tokensPerSecond: saved.tokensPerSecond, outcome: saved.outcome };
		}
	} catch {
		// Storage may be disabled. Keep the provider lock and use default settings.
	}
	return defaultSimulation;
}

export function saveSimulation(model: string, settings: Simulation) {
	chatLocalStorage.setItem(key(model), JSON.stringify(settings));
}

export function providerLock(providerId: string, model: string) {
	return {
		provider: { only: [providerId] },
		...(providerId === FAKE_PROVIDER_ID ? { simulation: simulationSettings(model) } : {}),
	};
}
