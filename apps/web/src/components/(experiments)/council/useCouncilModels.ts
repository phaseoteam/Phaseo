// Hook with the Council's available models, favourites and label and logo lookups.
import { chatLocalStorage } from "@/lib/chat/userStorage";
import { useEffect, useMemo, useState } from "react";
import {
	compareByReleaseDateDesc,
	getDefaultFavoriteModelIds,
	MODEL_SELECTOR_FAVORITES_STORAGE_KEY,
	normalizeFavoriteModelId,
} from "@/components/(chat)/playgroundConfig";
import type { GatewaySupportedModel } from "@/lib/fetchers/gateway/getGatewaySupportedModelIds";
import { pickLogoId, isFreeModelLabel } from "./councilHelpers";

export function useCouncilModels(models: GatewaySupportedModel[]) {
	const [favoriteModelIdSet, setFavoriteModelIdSet] = useState<Set<string>>(
		() => new Set(getDefaultFavoriteModelIds()),
	);

	useEffect(() => {
		try {
			const stored = chatLocalStorage.getItem(MODEL_SELECTOR_FAVORITES_STORAGE_KEY);
			if (!stored) return;
			const parsed = JSON.parse(stored);
			if (!Array.isArray(parsed)) return;
			setFavoriteModelIdSet(
				new Set(parsed.map((value) => normalizeFavoriteModelId(String(value)))),
			);
		} catch {
			setFavoriteModelIdSet(new Set(getDefaultFavoriteModelIds()));
		}
	}, []);

	const availableModels = useMemo(
		() =>
			models
				.filter((m) => m.isAvailable)
				.sort((a, b) =>
					compareByReleaseDateDesc(
						{ modelId: a.modelId, label: a.modelName ?? a.modelId, releaseDate: a.releaseDate ?? a.announcementDate ?? null },
						{ modelId: b.modelId, label: b.modelName ?? b.modelId, releaseDate: b.releaseDate ?? b.announcementDate ?? null },
					),
				),
		[models],
	);
	const modelOptions = useMemo(() => availableModels.map((m) => m.modelId), [availableModels]);
	const modelMetaById = useMemo(() => {
		const map = new Map<
			string,
			{
				label: string;
				providerId: string;
				organisationId: string | null;
				organisationName: string;
				releaseDate: string | null;
			}
		>();
		for (const m of availableModels) {
			map.set(m.modelId, {
				label: m.modelName ?? m.modelId,
				providerId: m.providerId,
				organisationId: m.organisationId ?? null,
				organisationName: m.organisationName ?? m.providerName ?? m.providerId,
				releaseDate: m.releaseDate ?? m.announcementDate ?? null,
			});
		}
		return map;
	}, [availableModels]);
	const getLabel = (id: string) => {
		const baseLabel = modelMetaById.get(id)?.label ?? id;
		if (isFreeModelLabel(id, baseLabel) && !/\(free\)/i.test(baseLabel)) {
			return `${baseLabel} (Free)`;
		}
		return baseLabel;
	};
	const getOptionLogoId = (id: string) =>
		pickLogoId(
			modelMetaById.get(id)?.organisationId ?? null,
			modelMetaById.get(id)?.providerId ?? "unknown",
		);
	const isFavoriteModel = (id: string) =>
		favoriteModelIdSet.has(normalizeFavoriteModelId(id));
	const getModelReleaseDate = (id: string) =>
		modelMetaById.get(id)?.releaseDate ?? null;
	const modelDisplay = {
		modelMetaById,
		getLabel,
		getOptionLogoId,
		isFavoriteModel,
		getModelReleaseDate,
	};
	return { availableModels, modelOptions, modelDisplay };
}

export type CouncilModelDisplay = ReturnType<typeof useCouncilModels>["modelDisplay"];
