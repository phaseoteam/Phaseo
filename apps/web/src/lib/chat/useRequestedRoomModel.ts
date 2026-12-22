import { useSearchParams } from "@/lib/navigation";
import type { GatewaySupportedModel } from "@/lib/fetchers/gateway/getGatewaySupportedModelIds";

/** Resolve the model-page link against the room's own available models. */
export function useRequestedRoomModel(models: GatewaySupportedModel[]) {
	const requested = useSearchParams().get("model")?.trim();
	if (!requested) return "";
	return models.find(item => item.modelId === requested)?.modelId
		?? models.find(item => item.selectorModelId === requested || item.internalModelId === requested)?.modelId
		?? "";
}
