import type { ModelGatewayMetadata } from "@/lib/fetchers/models/getModelGatewayMetadata";

/**
 * True when the model is callable on Phaseo but every live route needs the
 * customer's own provider key, set on the route or on its provider.
 */
export function isByokOnlyGateway(metadata: Pick<ModelGatewayMetadata, "activeProviders"> | null | undefined): boolean {
	const providers = metadata?.activeProviders ?? [];
	return providers.length > 0 && providers.every((provider) =>
		provider.credential_mode === "byok_only" || provider.provider?.credential_mode === "byok_only",
	);
}
