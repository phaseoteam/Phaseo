import type { getDataClient } from "@/data/supabase";
import type { Env } from "@/env";
import { installerProfile } from "./slack-agent-access";

type DataClient = ReturnType<typeof getDataClient>;

// Whether Connections (connected MCP servers) are on for someone: the Statsig gate
// mcp_connections, decided per signed-in user. It is the feature's only switch:
// Settings > Connections, the connections API and Chat all follow it, and the
// gateway asks the same gate (isMcpConnectionsAccessEnabled in
// apps/api/src/core/feature-flags.ts). Statsig is asked about the user the website
// identifies (email, Supabase ID, beta opt-in and beta features, and the selected
// workspace), as for the Slack agent gate. Target rollouts by user ID: the gateway
// can't send an email.
//
// Fails closed: no Statsig key outside local development, a Statsig error or a
// timeout all mean off. A recent answer is reused for a minute (a failure for 10 s),
// so turning the gate off takes effect within a minute.

export const MCP_CONNECTIONS_GATE = "mcp_connections";
const GATE_TIMEOUT_MS = 2_000;
const CACHE_TTL_MS = 60_000;
const FAILURE_TTL_MS = 10_000;
const CACHE_MAX_ENTRIES = 5_000;

export type McpConnectionsViewer = { userId: string; email: string | null; workspaceId: string };

const cache = new Map<string, { value: boolean; expiresAt: number }>();

export function __resetMcpConnectionsGateCacheForTests(): void {
	cache.clear();
}

function statsigEnvironmentTier(env: Env): "production" | "staging" | "development" {
	if (env.ENV === "production") return "production";
	if (env.ENV === "preview" || env.ENV === "staging") return "staging";
	return "development";
}

function remember(key: string, value: boolean, ttlMs: number): void {
	cache.delete(key);
	cache.set(key, { value, expiresAt: Date.now() + ttlMs });
	while (cache.size > CACHE_MAX_ENTRIES) {
		const oldest = cache.keys().next();
		if (oldest.done) break;
		cache.delete(oldest.value);
	}
}

async function checkGate(env: Env, client: DataClient, viewer: McpConnectionsViewer, statsigKey: string): Promise<{ value: boolean; definitive: boolean }> {
	const profile = await installerProfile(client, viewer.userId);
	try {
		const response = await fetch("https://api.statsig.com/v1/check_gate", {
			method: "POST",
			headers: { "Content-Type": "application/json", "statsig-api-key": statsigKey },
			body: JSON.stringify({
				gateName: MCP_CONNECTIONS_GATE,
				user: {
					userID: viewer.userId,
					...(viewer.email ? { email: viewer.email } : {}),
					customIDs: { supabaseUserID: viewer.userId, workspaceID: viewer.workspaceId },
					custom: { betaOptIn: profile.betaOptIn, betaFeatureKeys: profile.betaFeatureKeys, workspace_id: viewer.workspaceId },
					statsigEnvironment: { tier: statsigEnvironmentTier(env) },
				},
			}),
			signal: AbortSignal.timeout(GATE_TIMEOUT_MS),
		});
		if (!response.ok) return { value: false, definitive: false };
		const payload = (await response.json().catch(() => null)) as { value?: unknown; results?: Record<string, { value?: unknown }> } | null;
		if (typeof payload?.value === "boolean") return { value: payload.value, definitive: true };
		const nested = payload?.results?.[MCP_CONNECTIONS_GATE]?.value;
		return typeof nested === "boolean" ? { value: nested, definitive: true } : { value: false, definitive: false };
	} catch (error) {
		console.error("[web-api] Connections gate check failed", { workspaceId: viewer.workspaceId, error: error instanceof Error ? error.message : String(error) });
		return { value: false, definitive: false };
	}
}

export async function mcpConnectionsEnabled(env: Env, client: DataClient, viewer: McpConnectionsViewer): Promise<boolean> {
	const statsigKey = env.STATSIG_SERVER_KEY?.trim();
	// Local development without Statsig shows Connections; everywhere else a missing key means off.
	if (!statsigKey) return env.ENV === "development";
	const key = JSON.stringify([statsigEnvironmentTier(env), viewer.userId, viewer.workspaceId, viewer.email]);
	const cached = cache.get(key);
	if (cached && cached.expiresAt > Date.now()) return cached.value;
	const { value, definitive } = await checkGate(env, client, viewer, statsigKey);
	remember(key, value, definitive ? CACHE_TTL_MS : FAILURE_TTL_MS);
	return value;
}
