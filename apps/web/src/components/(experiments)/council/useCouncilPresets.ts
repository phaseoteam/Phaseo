// Hook that loads, selects and edits Council model presets, including saved custom groups.
import { useEffect, useMemo, useState } from "react";
import { useTranslations } from "@/i18n/react";
import {
	createExperimentsCouncilCustomPreset,
	deleteExperimentsCouncilCustomPreset,
	ensureExperimentsCouncilPresets,
	listExperimentsCouncilCustomPresets,
	listExperimentsCouncilRuns,
	saveExperimentsCouncilCustomPreset,
	saveExperimentsCouncilPreset,
	type ExperimentsCouncilCustomPresetRecord,
	type ExperimentsCouncilPresetRecord,
	type ExperimentsCouncilRunRecord,
} from "@/lib/indexeddb/experimentsCouncil";
import { buildDefaultCouncilPresets } from "@/lib/experiments/councilPresets";
import type { CouncilPresetOption, SetState } from "./councilTypes";
import {
	DEFAULT_MODEL_OPTIONS,
	clampModels,
	toSystemPresetOption,
	toCustomPresetOption,
	getPresetRef,
} from "./councilHelpers";

type UseCouncilPresetsOptions = {
	initialPresets: ExperimentsCouncilPresetRecord[];
	modelOptions: string[];
	setRuns: SetState<ExperimentsCouncilRunRecord[]>;
	setRunsLoaded: SetState<boolean>;
	setErrorMessage: SetState<string | null>;
};

export function useCouncilPresets({
	initialPresets,
	modelOptions,
	setRuns,
	setRunsLoaded,
	setErrorMessage,
}: UseCouncilPresetsOptions) {
	const t = useTranslations("Product.experimentsCouncil");
	const [presets, setPresets] = useState<CouncilPresetOption[]>(
		initialPresets.map(toSystemPresetOption),
	);
	const [selectedPresetRef, setSelectedPresetRef] = useState<string | null>(
		initialPresets[0] ? getPresetRef(toSystemPresetOption(initialPresets[0])) : null,
	);
	const [isSavingPresetInline, setIsSavingPresetInline] = useState(false);
	const [presetNameDraft, setPresetNameDraft] = useState("");
	const [isCreatingCustomPreset, setIsCreatingCustomPreset] = useState(false);
	const [isUpdatingCustomPreset, setIsUpdatingCustomPreset] = useState(false);
	const [isDeletingCustomPreset, setIsDeletingCustomPreset] = useState(false);
	const [dirtyCustomPresetIds, setDirtyCustomPresetIds] = useState<number[]>([]);

	const fallbackPresets = useMemo(
		() => buildDefaultCouncilPresets(modelOptions).map(toSystemPresetOption),
		[modelOptions],
	);
	const effectivePresets = presets.length > 0 ? presets : fallbackPresets;
	const corePresets = useMemo(
		() =>
			effectivePresets.filter(
				(preset) =>
					preset.sourceStore === "presets" &&
					(preset.key === "intelligence" || preset.key === "budget" || preset.key === "custom"),
			),
		[effectivePresets],
	);
	const customUserPresets = useMemo(
		() => effectivePresets.filter((preset) => preset.sourceStore === "custom_presets"),
		[effectivePresets],
	);

	useEffect(() => {
		let active = true;
		const init = async () => {
			const fallback = modelOptions.length > 0 ? modelOptions : DEFAULT_MODEL_OPTIONS;

			void listExperimentsCouncilRuns()
				.then((initialRuns) => {
					if (!active) return;
					setRuns(initialRuns);
					setRunsLoaded(true);
				})
				.catch(() => {
					if (!active) return;
					setRunsLoaded(true);
				});

			const initialPresets = await ensureExperimentsCouncilPresets(fallback, fallback);
			const initialCustomPresets = await listExperimentsCouncilCustomPresets();
			if (!active) return;

			const supported = new Set(modelOptions);
			const seed = modelOptions.slice(0, Math.min(3, modelOptions.length));
			const normalizedPresets: ExperimentsCouncilPresetRecord[] = [];
			for (const preset of initialPresets) {
				const filtered = clampModels(preset.sourceModels).filter((modelId) =>
					supported.has(modelId),
				);
				const normalizedModels =
					preset.sourceModels.length === 0 ? [] : filtered.length > 0 ? filtered : seed;
				const normalizedSynth =
					preset.synthesisModelSlug && supported.has(preset.synthesisModelSlug)
						? preset.synthesisModelSlug
						: normalizedModels[0] ?? null;
				const changed =
					normalizedModels.length !== preset.sourceModels.length ||
					normalizedModels.some((modelId, idx) => modelId !== preset.sourceModels[idx]) ||
					(preset.synthesisModelSlug ?? null) !== normalizedSynth;
				if (changed) {
					const saved = await saveExperimentsCouncilPreset({
						...preset,
						sourceModels: normalizedModels,
						synthesisModelSlug: normalizedSynth,
					});
					normalizedPresets.push(saved);
				} else {
					normalizedPresets.push(preset);
				}
			}
			const normalizedCustomPresets: ExperimentsCouncilCustomPresetRecord[] = [];
			for (const preset of initialCustomPresets) {
				const filtered = clampModels(preset.sourceModels).filter((modelId) =>
					supported.has(modelId),
				);
				const normalizedModels =
					preset.sourceModels.length === 0 ? [] : filtered.length > 0 ? filtered : seed;
				const normalizedSynth =
					preset.synthesisModelSlug && supported.has(preset.synthesisModelSlug)
						? preset.synthesisModelSlug
						: normalizedModels[0] ?? null;
				const changed =
					normalizedModels.length !== preset.sourceModels.length ||
					normalizedModels.some((modelId, idx) => modelId !== preset.sourceModels[idx]) ||
					(preset.synthesisModelSlug ?? null) !== normalizedSynth;
				if (changed) {
					const saved = await saveExperimentsCouncilCustomPreset({
						...preset,
						sourceModels: normalizedModels,
						synthesisModelSlug: normalizedSynth,
					});
					normalizedCustomPresets.push(saved);
				} else {
					normalizedCustomPresets.push(preset);
				}
			}

			const mergedPresets = [
				...normalizedPresets.map(toSystemPresetOption),
				...normalizedCustomPresets.map(toCustomPresetOption),
			];
			setPresets(mergedPresets);
			setSelectedPresetRef((current) => {
				if (current && mergedPresets.some((preset) => getPresetRef(preset) === current)) {
					return current;
				}
				return mergedPresets[0] ? getPresetRef(mergedPresets[0]) : current ?? null;
			});
		};
		void init();
		return () => {
			active = false;
		};
	}, [modelOptions, setRunsLoaded, setRuns]);

	const selectedPreset = useMemo(() => {
		if (selectedPresetRef != null) {
			return (
				effectivePresets.find((preset) => getPresetRef(preset) === selectedPresetRef) ??
				effectivePresets[0] ??
				null
			);
		}
		return effectivePresets[0] ?? null;
	}, [effectivePresets, selectedPresetRef]);
	const isSelectedSystemCustom =
		selectedPreset?.sourceStore === "presets" && selectedPreset.key === "custom";
	const selectedCustomPresetId =
		selectedPreset?.sourceStore === "custom_presets" && typeof selectedPreset.id === "number"
			? selectedPreset.id
			: null;
	const isSelectedCustomPresetDirty =
		selectedCustomPresetId != null && dirtyCustomPresetIds.includes(selectedCustomPresetId);
	const canSaveCustomPreset =
		isSelectedSystemCustom && (selectedPreset?.sourceModels.length ?? 0) >= 2;
	const canUpdateSelectedCustomPreset =
		selectedCustomPresetId != null &&
		isSelectedCustomPresetDirty &&
		(selectedPreset?.sourceModels.length ?? 0) > 0;
	const canDeleteSelectedCustomPreset = selectedCustomPresetId != null;
	const updatePresetModels = async (nextModels: string[]) => {
		if (!selectedPreset || !selectedPreset.id) return;
		const normalized = clampModels(nextModels);
		if (selectedPreset.sourceStore === "presets" && selectedPreset.key === "custom") {
			const updated = await saveExperimentsCouncilPreset({
				id: selectedPreset.id,
				key: selectedPreset.key,
				name: selectedPreset.name,
				description: selectedPreset.description,
				sourceModels: normalized,
				synthesisModelSlug: normalized[0] ?? null,
				isSystem: selectedPreset.isSystem,
				createdAt: selectedPreset.createdAt,
				updatedAt: selectedPreset.updatedAt,
			});
			setPresets((current) =>
				current.map((row) =>
					row.sourceStore === "presets" && row.id === updated.id
						? toSystemPresetOption(updated)
						: row,
				),
			);
			return;
		}
		if (selectedPreset.sourceStore === "custom_presets") {
			setPresets((current) =>
				current.map((row) =>
					row.sourceStore === "custom_presets" && row.id === selectedPreset.id
						? {
								...row,
								sourceModels: normalized,
								synthesisModelSlug: normalized[0] ?? null,
								updatedAt: new Date().toISOString(),
							}
						: row,
				),
			);
			setDirtyCustomPresetIds((current) =>
				current.includes(selectedPreset.id as number)
					? current
					: [...current, selectedPreset.id as number],
			);
			return;
		}
		const updated = await saveExperimentsCouncilPreset({
			id: selectedPreset.id,
			key: selectedPreset.key,
			name: selectedPreset.name,
			description: selectedPreset.description,
			sourceModels: normalized,
			synthesisModelSlug: normalized[0] ?? null,
			isSystem: selectedPreset.isSystem,
			createdAt: selectedPreset.createdAt,
			updatedAt: selectedPreset.updatedAt,
		});
		setPresets((current) =>
			current.map((row) =>
				row.sourceStore === "presets" && row.id === updated.id
					? toSystemPresetOption(updated)
					: row,
			),
		);
	};

	const removePresetModel = (index: number) => {
		if (!selectedPreset) return;
		const next = selectedPreset.sourceModels.filter((_, i) => i !== index);
		void updatePresetModels(next);
	};

	const createCustomPreset = async (name: string) => {
		if (!selectedPreset) return;
		if (selectedPreset.key !== "custom") {
			setErrorMessage(t("selectCustomPreset"));
			return;
		}
		const sourceModels = clampModels(selectedPreset.sourceModels);
		if (sourceModels.length < 2) {
			setErrorMessage(t("selectTwoModels"));
			return;
		}
		const normalizedName = name.trim();
		if (!normalizedName) {
			setErrorMessage(t("presetNameRequired"));
			return;
		}
		setIsCreatingCustomPreset(true);
		setErrorMessage(null);
		const createdAt = new Date().toISOString();
		try {
			const saved = await createExperimentsCouncilCustomPreset({
				name: normalizedName,
				description: "Custom user preset.",
				sourceModels,
				synthesisModelSlug: selectedPreset.synthesisModelSlug ?? sourceModels[0] ?? null,
				createdAt,
				updatedAt: createdAt,
			});
			const savedOption = toCustomPresetOption(saved);
			setPresets((current) => [...current, savedOption]);
			setSelectedPresetRef(getPresetRef(savedOption));
			setIsSavingPresetInline(false);
			setPresetNameDraft("");
		} catch {
			setErrorMessage(t("saveCustomPresetFailed"));
		} finally {
			setIsCreatingCustomPreset(false);
		}
	};

	const updateSelectedCustomPreset = async () => {
		if (!selectedPreset || selectedPreset.sourceStore !== "custom_presets" || !selectedPreset.id) {
			return;
		}
		const sourceModels = clampModels(selectedPreset.sourceModels);
		if (sourceModels.length === 0) {
			setErrorMessage(t("selectOneModel"));
			return;
		}
		setIsUpdatingCustomPreset(true);
		setErrorMessage(null);
		try {
			const saved = await saveExperimentsCouncilCustomPreset({
				id: selectedPreset.id,
				name: selectedPreset.name,
				description: selectedPreset.description,
				sourceModels,
				synthesisModelSlug: sourceModels[0] ?? null,
				createdAt: selectedPreset.createdAt,
				updatedAt: selectedPreset.updatedAt,
			});
			setPresets((current) =>
				current.map((row) =>
					row.sourceStore === "custom_presets" && row.id === saved.id
						? toCustomPresetOption(saved)
						: row,
				),
			);
			setDirtyCustomPresetIds((current) =>
				current.filter((id) => id !== (saved.id as number)),
			);
		} catch {
			setErrorMessage(t("updatePresetFailed"));
		} finally {
			setIsUpdatingCustomPreset(false);
		}
	};

	const deleteSelectedCustomPreset = async () => {
		if (!selectedPreset || selectedPreset.sourceStore !== "custom_presets" || !selectedPreset.id) {
			return;
		}
		setIsDeletingCustomPreset(true);
		setErrorMessage(null);
		try {
			await deleteExperimentsCouncilCustomPreset(selectedPreset.id);
			const deletedId = selectedPreset.id;
			setDirtyCustomPresetIds((current) => current.filter((id) => id !== deletedId));
			const filtered = presets.filter(
				(row) => !(row.sourceStore === "custom_presets" && row.id === deletedId),
			);
			setPresets(filtered);
			const fallbackSelection = filtered.find(
				(row) => row.sourceStore === "presets" && row.key === "custom",
			);
			setSelectedPresetRef(
				fallbackSelection ? getPresetRef(fallbackSelection) : filtered[0] ? getPresetRef(filtered[0]) : null,
			);
		} catch {
			setErrorMessage(t("deletePresetFailed"));
		} finally {
			setIsDeletingCustomPreset(false);
		}
	};
	return {
		corePresets,
		customUserPresets,
		selectedPreset,
		setSelectedPresetRef,
		isSavingPresetInline,
		setIsSavingPresetInline,
		presetNameDraft,
		setPresetNameDraft,
		isCreatingCustomPreset,
		isUpdatingCustomPreset,
		isDeletingCustomPreset,
		canSaveCustomPreset,
		canUpdateSelectedCustomPreset,
		canDeleteSelectedCustomPreset,
		updatePresetModels,
		removePresetModel,
		createCustomPreset,
		updateSelectedCustomPreset,
		deleteSelectedCustomPreset,
	};
}

export type CouncilPresetsState = ReturnType<typeof useCouncilPresets>;
