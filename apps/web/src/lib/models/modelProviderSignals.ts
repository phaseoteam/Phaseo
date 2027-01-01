// The model page's indexability gate needs the live routing count. Gateway
// metadata omits external providers whose route carries an explicit override,
// so prefer the availability RPC and only fall back to gateway metadata when
// availability could not be read.
import type { ModelGatewayMetadata } from "@/lib/fetchers/models/getModelGatewayMetadata";
import { countModelMetadataProviders } from "@/lib/models/modelDescription";

export function modelIndexabilityProviderSignals(
	gatewayMetadata: Pick<ModelGatewayMetadata, "providers" | "activeProviders"> | null,
	availability: { activeProviderCount: number } | null,
): { providerCount?: number; activeProviderCount?: number } {
	return {
		providerCount: gatewayMetadata ? countModelMetadataProviders(gatewayMetadata.providers) : undefined,
		activeProviderCount: availability
			? availability.activeProviderCount
			: gatewayMetadata
				? countModelMetadataProviders(gatewayMetadata.activeProviders)
				: undefined,
	};
}
