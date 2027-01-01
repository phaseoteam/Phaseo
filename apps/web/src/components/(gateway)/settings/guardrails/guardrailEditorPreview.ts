// Why a model or provider is or isn't available under the guardrail being edited, for the live preview.

import { capabilityPrivacyDecision } from "./capabilityPrivacyDecision";
import {
	type SensitiveInfoAction,
	type SensitiveInfoRulePayload,
	type ProviderRestrictionMode,
} from "@/features/settings/guardrails/actions";
import {
	getDefaultSensitiveInfoRules,
	getSensitiveInfoRuleDefinitions,
	normalizeSensitiveInfoAction,
} from "./sensitiveInfoPreview";

export type ActiveProviderModel = {
	providerId: string;
	apiModelId: string;
	internalModelId: string | null;
	internalModelName?: string | null;
	organisationId?: string | null;
	organisationName?: string | null;
	providerPolicy?: {
		zeroDataRetention: boolean;
		dataPolicyTier: string;
		dataPolicyConfidence: string;
	};
	capabilities?: Array<{ id: string; dataPolicy: Record<string, unknown> | null }>;
};

export function buildModelAvailabilityReason(args: {
	modelAllowed: boolean;
	modelMode: ProviderRestrictionMode;
	selectedModelIds: string[];
	providerStates: PreviewModelProviderState[];
	translate: (key: string) => string;
}): string | null {
	if (args.modelAllowed && args.providerStates.some((state) => state.accessible)) {
		return null;
	}
	if (!args.modelAllowed) {
		if (args.modelMode === "allowlist") {
			return args.selectedModelIds.length > 0
				? args.translate("availabilityExcludedModelAllowlist")
				: args.translate("availabilityNoModelAllowlistSelection");
		}
		if (args.modelMode === "blocklist") {
			return args.translate("availabilityExcludedModelBlocklist");
		}
	}
	const reasonCodes = new Set(args.providerStates.map((state) => state.reasonCode));
	if (reasonCodes.size === 1) {
		const [reasonCode] = reasonCodes;
		if (reasonCode === "zdr_required") return args.translate("availabilityZdrNotVerified");
		if (reasonCode === "data_policy_unknown") return args.translate("availabilityDataPolicyUnknown");
		if (reasonCode === "data_policy_unverified") return args.translate("availabilityDataPolicyUnverified");
		if (reasonCode === "logging_disabled") return args.translate("availabilityLoggingDisabled");
		if (reasonCode === "safety_retention_disabled") return args.translate("availabilitySafetyRetentionDisabled");
		if (reasonCode === "training_disabled") return args.translate("availabilityTrainingDisabled");
		if (reasonCode === "provider_restriction") return args.translate("availabilityProviderRestriction");
	}
	if (reasonCodes.size === 1 && reasonCodes.has("available")) {
		return args.translate("availabilityNoProviderRoutable");
	}
	return args.translate("availabilityNoProviderMatches");
}

export function normalizeSensitiveInfoRules(
	value: SensitiveInfoRulePayload[] | null | undefined,
	defaultAction: SensitiveInfoAction,
): SensitiveInfoRulePayload[] {
	if (!Array.isArray(value) || value.length === 0) {
		return getDefaultSensitiveInfoRules(defaultAction);
	}
	const allowedIds = new Set(getSensitiveInfoRuleDefinitions().map((rule) => rule.id));
	const normalized: SensitiveInfoRulePayload[] = [];
	for (const rule of value) {
		if (rule.kind === "custom") {
			normalized.push({
				id: String(rule.id ?? "").trim(),
				kind: "custom",
				enabled: Boolean(rule.enabled),
				action: normalizeSensitiveInfoAction(rule.action),
				name: String(rule.name ?? "").trim(),
				pattern: String(rule.pattern ?? ""),
				flags:
					typeof rule.flags === "string" && rule.flags.trim().length > 0
						? rule.flags.trim().toLowerCase()
						: null,
			});
			continue;
		}
		if (!allowedIds.has(rule.id)) continue;
		normalized.push({
			id: rule.id,
			kind: "builtin",
			enabled: Boolean(rule.enabled),
			action: normalizeSensitiveInfoAction(rule.action),
		});
	}
	return normalized;
}

export function formatModelPreviewTitle(args: {
	organisationName: string | null | undefined;
	organisationId: string | null | undefined;
	internalModelName: string | null | undefined;
	internalModelId: string | null | undefined;
	apiModelId: string;
}): string {
	const orgLabel =
		typeof args.organisationName === "string" && args.organisationName.trim().length > 0
			? args.organisationName.trim()
			: typeof args.organisationId === "string" && args.organisationId.trim().length > 0
				? args.organisationId.trim()
				: null;
	const modelLabel =
		typeof args.internalModelName === "string" && args.internalModelName.trim().length > 0
			? args.internalModelName.trim()
			: typeof args.internalModelId === "string" && args.internalModelId.trim().length > 0
				? args.internalModelId.split("/").slice(1).join("/").trim() ||
					args.internalModelId.trim()
				: args.apiModelId.trim();
	return orgLabel ? `${orgLabel}: ${modelLabel}` : modelLabel;
}

export type PreviewModelProviderState = {
	providerId: string;
	accessible: boolean;
	reason: string;
	reasonCode: "available" | "provider_restriction" | "model_restriction" | "zdr_required" | "data_policy_unknown" | "data_policy_unverified" | "logging_disabled" | "safety_retention_disabled" | "training_disabled";
};

export function buildProviderReason(args: {
	row: ActiveProviderModel;
	providerAllowed: boolean;
	modelAllowed: boolean;
	privacyZdrOnly: boolean;
	privacyEnableInputOutputLogging: boolean;
	privacyEnablePaidMayTrain: boolean;
	privacyEnableFreeMayTrain: boolean;
	privacyEnableSafetyRetention?: boolean;
	privacyZdrAllowSafetyRetention?: boolean;
	accountProviderAllowed: boolean;
	accountModelAllowed: boolean;
}): { reasonCode: PreviewModelProviderState["reasonCode"] } {
	if (!args.accountProviderAllowed) return { reasonCode: "provider_restriction" };
	if (!args.accountModelAllowed) return { reasonCode: "model_restriction" };
	if (!args.providerAllowed) {
		return { reasonCode: "provider_restriction" };
	}
	if (!args.modelAllowed) return { reasonCode: "model_restriction" };
	const capabilities = args.row?.capabilities?.length ? args.row.capabilities : [{ id: "inference", dataPolicy: null }];
	const decisions = capabilities.map((capability) => capabilityPrivacyDecision({ ...args, capability }));
	if (decisions.some((decision) => decision.accessible)) {
		return { reasonCode: "available" };
	}
	return { reasonCode: decisions[0]!.reasonCode };
}
