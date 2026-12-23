import type { ProviderInfrastructure as Profile } from "@/lib/fetchers/api-providers/types";

export const trainingLabels = {
	no_train: "noTraining", may_train: "mayTrain", opt_in: "trainingOptIn",
	opt_out_available: "trainingOptOut", enterprise_no_train: "enterpriseNoTraining",
	provider_dependent: "providerDependent", deployment_dependent: "deploymentDependent", unknown: "unknown",
} as const;

export const retentionLabels = {
	zero: "zeroRetention", safety: "dataPolicySafety", limited: "limitedRetention",
	retained: "retainsPrompts", configurable: "configurableRetention",
	provider_dependent: "providerDependent", deployment_dependent: "deploymentDependent", unknown: "unknown",
} as const;

export const verificationLabels = {
	provider: "providerDocumented", contract: "contractConfirmed", third_party: "thirdPartyReported",
	provisional: "provisionalPolicy", unverified: "unverifiedPolicy",
} as const;

export function directoryPrivacy(p: Profile) {
	const summary = p.privacy_evidence?.find(item => item.summary &&
		(item.verification === "provider" || item.verification === "contract"));
	const policy = summary?.training ?? p.prompt_training_policy;
	const training = policy === "no_training" ? "no_train" : policy === "opt_out" ? "opt_out_available" : policy;
	const retention = summary?.retention ?? (
		p.data_policy_tier === "safety" ? "safety" :
		p.zero_data_retention === true ? "zero" :
		(p.data_retention_days ?? 0) > 0 ? "limited" :
		p.data_policy_tier === "logs" ? "retained" : "unknown"
	);
	return {
		training: training && Object.hasOwn(trainingLabels, training) ? training as keyof typeof trainingLabels : "unknown" as const,
		retention: Object.hasOwn(retentionLabels, retention) ? retention as keyof typeof retentionLabels : "unknown" as const,
		days: summary?.retention ? summary.days : p.data_retention_days,
	};
}
