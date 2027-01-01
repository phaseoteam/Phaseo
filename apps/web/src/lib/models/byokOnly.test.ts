import { describe, expect, it } from "vitest";
import type { GatewayProviderModel } from "@/lib/fetchers/models/getModelGatewayMetadata";
import { isByokOnlyGateway } from "./byokOnly";

const provider = (overrides: Partial<GatewayProviderModel> = {}) =>
	({ credential_mode: "managed_and_byok", provider: null, ...overrides }) as GatewayProviderModel;

describe("isByokOnlyGateway", () => {
	it("is true when every active provider needs the customer's key", () => {
		expect(isByokOnlyGateway({ activeProviders: [provider({ credential_mode: "byok_only" })] })).toBe(true);
	});

	it("counts a BYOK-only provider policy", () => {
		expect(isByokOnlyGateway({
			activeProviders: [provider({ provider: { credential_mode: "byok_only" } as GatewayProviderModel["provider"] })],
		})).toBe(true);
	});

	it("is false when any active provider is managed", () => {
		expect(isByokOnlyGateway({
			activeProviders: [provider({ credential_mode: "byok_only" }), provider()],
		})).toBe(false);
	});

	it("is false with no active providers, so plain limited-access models keep their banner", () => {
		expect(isByokOnlyGateway({ activeProviders: [] })).toBe(false);
		expect(isByokOnlyGateway(null)).toBe(false);
	});
});
