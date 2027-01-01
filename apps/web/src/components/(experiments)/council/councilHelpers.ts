// Small Council helpers: model list limits, logo ids and preset records.
import type {
	ExperimentsCouncilCustomPresetRecord,
	ExperimentsCouncilPresetRecord,
} from "@/lib/indexeddb/experimentsCouncil";
import { resolveLogo } from "@/lib/logos";
import type { CouncilPresetOption } from "./councilTypes";

export const DEFAULT_MODEL_OPTIONS = [
	"anthropic/claude-opus-4.6",
	"openai/gpt-5.4",
	"google/gemini-3.1-pro-preview",
	"minimax/minimax-m3",
];

export function clampModels(models: string[]) {
	const out: string[] = [];
	for (const model of models) {
		const next = model.trim();
		if (!next || out.includes(next)) continue;
		out.push(next);
		if (out.length >= 4) break;
	}
	return out;
}

export function getLogoId(value: string) {
	const provider = value.trim().toLowerCase();
	if (!provider) return "unknown";
	if (provider === "xai") return "spacex-ai";
	return provider;
}

export function pickLogoId(organisationId: string | null, providerId: string) {
	if (organisationId) {
		const resolved = resolveLogo(organisationId, { fallbackToColor: false });
		if (resolved.src) return organisationId;
	}
	return providerId;
}

export function isFreeModelLabel(modelId: string, label: string): boolean {
	if (modelId.endsWith(":free")) return true;
	return /\(free\)/i.test(label);
}

export function toSystemPresetOption(preset: ExperimentsCouncilPresetRecord): CouncilPresetOption {
	return {
		...preset,
		sourceStore: "presets",
	};
}

export function toCustomPresetOption(
	preset: ExperimentsCouncilCustomPresetRecord,
): CouncilPresetOption {
	return {
		id: preset.id,
		key: `custom-${preset.id ?? "draft"}`,
		name: preset.name,
		description: preset.description,
		sourceModels: preset.sourceModels,
		synthesisModelSlug: preset.synthesisModelSlug,
		isSystem: false,
		createdAt: preset.createdAt,
		updatedAt: preset.updatedAt,
		sourceStore: "custom_presets",
	};
}

export function getPresetRef(preset: Pick<CouncilPresetOption, "sourceStore" | "id" | "key">): string {
	return `${preset.sourceStore}:${preset.id ?? preset.key}`;
}
