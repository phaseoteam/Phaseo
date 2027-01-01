
import { flag } from "@/lib/flags/flag";
import type { StatsigUser } from "statsig-node-lite";

import { checkStatsigGate, getStatsigExperiment, getStatsigServerKey } from "@/lib/statsig/server";
import {
	BATCH_API_GATE,
	VIDEO_API_GATE,
	REALTIME_VOICE_GATE,
	GATEWAY_IO_LOGGING_GATE,
	AUTO_ROUTING_GATE,
	REQUEST_CLASSIFIERS_GATE,
	MODEL_SUCCESSOR_REDIRECT_GATE,
	WORKLOAD_IDENTITY_GATE,
	SLACK_AGENT_GATE,
	ACCOUNT_SESSIONS_GATE,
	PRESET_EXPERIMENTS_GATE,
	SAML_SSO_GATE,
	CATALOGUE_GAMES_PREVIEW_GATE,
	ENTERPRISE_SELF_SERVE_PREVIEW_GATE,
	NEW_LANDING_PAGE_EXPERIMENT,
	NEW_LANDING_PAGE_GATE,
	type GatewayHeroVariant,
} from "@/lib/statsig/shared";

import { identify, identifyWorkspaceOwner } from "./identify";
import { isAdminViewer } from "@/lib/auth/getViewerRole";

/**
 * A Statsig feature gate decided for the viewer (or the user `identifyUser`
 * returns). Off when no Statsig server key is configured; evaluation errors
 * reach the caller.
 */
function statsigGate(key: string, identifyUser: () => Promise<StatsigUser> = identify) {
	return flag<boolean>({
		key,
		decide: async () => {
			if (!getStatsigServerKey()) return false;
			return checkStatsigGate(await identifyUser(), key);
		},
	});
}

export const gatewayNewHeroFlag = statsigGate(NEW_LANDING_PAGE_GATE);

export const gatewayHeroVariantExperiment = flag<GatewayHeroVariant>({
	key: NEW_LANDING_PAGE_EXPERIMENT,
	decide: async () => {
		if (!getStatsigServerKey()) return "classic";
		const experiment = await getStatsigExperiment(await identify(), NEW_LANDING_PAGE_EXPERIMENT);
		const variant = experiment?.get<GatewayHeroVariant>("variant", "classic");
		return variant === "experimental" ? "experimental" : "classic";
	},
});

export const batchApiFlag = statsigGate(BATCH_API_GATE);

export const gatewayIoLoggingFlag = statsigGate(GATEWAY_IO_LOGGING_GATE);

async function gateOrAdmin(gate: () => Promise<boolean>, admin = isAdminViewer()): Promise<boolean> {
	const [gateEnabled, isAdmin] = await Promise.all([
		gate().catch(() => false),
		admin.catch(() => false),
	]);
	return gateEnabled || isAdmin;
}

export async function webhookSettingsEnabled(): Promise<boolean> {
	return gateOrAdmin(batchApiFlag);
}

export const autoRoutingFlag = statsigGate(AUTO_ROUTING_GATE);

export const requestClassifiersFlag = statsigGate(REQUEST_CLASSIFIERS_GATE);

// Decided for the workspace owner, as the gateway does, so the settings
// control only shows where the redirect can actually happen.
export const modelSuccessorRedirectFlag = statsigGate(MODEL_SUCCESSOR_REDIRECT_GATE, identifyWorkspaceOwner);

// Decided for the workspace owner, as the gateway does, so Settings → Trusted
// workloads only shows where the gateway accepts workload tokens.
export const workloadIdentityFlag = statsigGate(WORKLOAD_IDENTITY_GATE, identifyWorkspaceOwner);

export const slackAgentFlag = statsigGate(SLACK_AGENT_GATE);

export const accountSessionsFlag = statsigGate(ACCOUNT_SESSIONS_GATE);

/**
 * Settings → Account → Sessions, recording which browser each session uses, the new sign-in email
 * and signing out other sessions when two-step sign-in is removed. A failed check is a no.
 */
export async function accountSessionsEnabled(): Promise<boolean> {
	return accountSessionsFlag().catch(() => false);
}

/**
 * Settings → Slack stays hidden until the hosted Slack app exists. Phaseo admins
 * see it anyway, to test with their own Slack app; web-api still checks roles.
 */
export async function slackAgentSettingsEnabled(): Promise<boolean> {
	return gateOrAdmin(slackAgentFlag);
}

/** Share the role lookup only within this sidebar load. */
export async function settingsSidebarIntegrationFlags() {
	const admin = isAdminViewer();
	const [showWebhooks, showSlackAgent] = await Promise.all([
		gateOrAdmin(batchApiFlag, admin),
		gateOrAdmin(slackAgentFlag, admin),
	]);
	return { showWebhooks, showSlackAgent };
}

export const presetExperimentsFlag = statsigGate(PRESET_EXPERIMENTS_GATE);

export async function presetExperimentsEnabled(): Promise<boolean> {
	return presetExperimentsFlag();
}

export const samlSsoFlag = statsigGate(SAML_SSO_GATE);

// These rooms are generally available; backend operational controls still apply.
export const videoApiFlag = flag<boolean>({
	key: VIDEO_API_GATE,
	decide: () => true,
});

// The Video API itself is still gated per workspace (the gateway checks the
// same gate on /v1/videos), so Settings → Feature Preview reads this one.
export const videoApiAccessFlag = statsigGate(VIDEO_API_GATE);

export const realtimeVoiceFlag = flag<boolean>({
	key: REALTIME_VOICE_GATE,
	decide: () => true,
});

export const catalogueGamesPreviewFlag = statsigGate(CATALOGUE_GAMES_PREVIEW_GATE);

export const enterpriseSelfServePreviewFlag = statsigGate(ENTERPRISE_SELF_SERVE_PREVIEW_GATE);

export async function enterpriseSelfServePreviewEnabled(): Promise<boolean> {
	// Statsig controls rollout; mutation handlers still require workspace billing admins.
	return process.env.NODE_ENV === "development"
		|| await enterpriseSelfServePreviewFlag().catch(() => false);
}
