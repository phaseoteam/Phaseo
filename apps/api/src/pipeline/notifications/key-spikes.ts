import { getCache, getSupabaseAdmin } from "@/runtime/env";
import { setKeyVersion } from "@/core/kv";

// Spike protection for API keys. Every 5 minutes, after the analytics outbox has rebuilt the
// usage rollups, public.sweep_key_spikes compares each key's spend in the last hour with its
// usual hourly spend (the week before). At 5x usual and $20 it emails the workspace's owners and
// admins; at 10x and $100, in workspaces set to pause (the default), it also pauses the key.
// Paused keys are dropped from the gateway's key cache here, so the next request is refused.
// Runs behind KEY_SPIKE_PROTECTION_ENABLED.

export type KeySpikeSweepSummary = { alerts: number; paused: string[]; invalidated: number; invalidationFailed: number };

export function parseKeySpikeSweep(data: unknown): { alerts: number; paused: string[] } {
	const value = (data && typeof data === "object" ? data : {}) as Record<string, unknown>;
	const alerts = Number(value.alerts);
	return {
		alerts: Number.isFinite(alerts) ? alerts : 0,
		paused: Array.isArray(value.paused) ? value.paused.filter((id): id is string => typeof id === "string" && id.length > 0) : [],
	};
}

/** Drops a key from the gateway's caches (by id and by kid), as the control API does after a change. */
async function invalidateKeyCache(id: string, kid: string | null) {
	const version = Date.now();
	await setKeyVersion("id", id, version);
	if (kid) {
		await setKeyVersion("kid", kid, version);
		await getCache().delete(`gateway:key:${kid}`);
	}
}

export async function runKeySpikeSweep(now = new Date()): Promise<KeySpikeSweepSummary> {
	const supabase = getSupabaseAdmin();
	const { data, error } = await supabase.rpc("sweep_key_spikes", { p_now: now.toISOString() });
	if (error) throw new Error(`key_spike_sweep_failed:${error.message ?? "unknown"}`);
	const result = parseKeySpikeSweep(data);
	let invalidated = 0;
	let invalidationFailed = 0;
	if (result.paused.length) {
		const { data: keys, error: keysError } = await supabase.from("keys").select("id,kid").in("id", result.paused);
		if (keysError) throw new Error(`key_spike_kid_lookup_failed:${keysError.message ?? "unknown"}`);
		for (const key of (keys ?? []) as Array<{ id: string; kid: string | null }>) {
			try {
				await invalidateKeyCache(String(key.id), key.kid ? String(key.kid) : null);
				invalidated += 1;
			} catch (cacheError) {
				invalidationFailed += 1;
				console.error("key_spike_cache_invalidation_failed", { keyId: key.id, message: cacheError instanceof Error ? cacheError.message : String(cacheError) });
			}
		}
	}
	return { ...result, invalidated, invalidationFailed };
}

function escapeHtml(value: string): string {
	return value
		.replaceAll("&", "&amp;")
		.replaceAll("<", "&lt;")
		.replaceAll(">", "&gt;")
		.replaceAll("\"", "&quot;")
		.replaceAll("'", "&#39;");
}

function money(value: unknown): string {
	const amount = Number(value);
	return new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" }).format(Number.isFinite(amount) ? amount : 0);
}

/** The email to owners and admins: an alert, or that the key was paused and how to turn it back on. */
export function renderKeySpikeEmail(payload: Record<string, unknown> | null) {
	const paused = payload?.action === "paused";
	const keyName = typeof payload?.key_name === "string" && payload.key_name.trim() ? payload.key_name.trim().slice(0, 120) : "An API key";
	const prefix = typeof payload?.key_prefix === "string" && payload.key_prefix.trim() ? payload.key_prefix.trim().slice(0, 40) : null;
	const workspace = typeof payload?.workspace_name === "string" && payload.workspace_name.trim() ? payload.workspace_name.trim().slice(0, 120) : "your workspace";
	const workspaceId = typeof payload?.workspace_id === "string" && /^[0-9a-f-]{36}$/i.test(payload.workspace_id) ? payload.workspace_id : null;
	const recent = money(payload?.recent_usd);
	const usual = money(payload?.baseline_usd);
	const label = prefix ? `${keyName} (${prefix}…)` : keyName;

	const subject = paused
		? `Paused: ${keyName} spent ${recent} in an hour`
		: `Unusual spend: ${keyName} spent ${recent} in an hour`;
	const lead = paused
		? `${label} in ${workspace} spent ${recent} in the last hour, against a usual ${usual} an hour, so Phaseo paused it. Requests with this key are refused until it is turned back on.`
		: `${label} in ${workspace} spent ${recent} in the last hour, against a usual ${usual} an hour. It is still working.`;
	const next = paused
		? "If you expected this, turn the key back on under Settings > API Keys. If you didn't, rotate the key: it may have leaked."
		: "If you didn't expect this, pause or rotate the key: it may have leaked. A much bigger spike pauses it automatically.";
	// The key detail page is addressed by name, workspace and prefix (web keyDetailHref).
	const link = workspaceId && prefix && typeof payload?.key_name === "string"
		? `https://phaseo.app/settings/keys/${encodeURIComponent(payload.key_name)}?${new URLSearchParams({ workspaceId, prefix }).toString()}`
		: "https://phaseo.app/settings/keys";
	const settings = "Change spike protection under Settings > Key Security.";

	return {
		subject,
		html: [
			"<div style=\"font-family: ui-sans-serif, system-ui; line-height: 1.5;\">",
			`<h2 style="margin: 0 0 12px;">${escapeHtml(subject)}</h2>`,
			`<p style="margin: 0 0 12px;">${escapeHtml(lead)}</p>`,
			`<p style="margin: 0 0 12px;"><strong>${escapeHtml(next)}</strong></p>`,
			`<p style="margin: 0 0 12px;"><a href="${link}">${paused ? "Review and turn the key back on" : "Review the key"}</a></p>`,
			`<p style="margin: 0; color: #71717a; font-size: 13px;">${escapeHtml(settings)}</p>`,
			"</div>",
		].join(""),
		text: [subject, "", lead, "", next, "", `${paused ? "Review and turn the key back on" : "Review the key"}: ${link}`, "", settings].join("\n"),
	};
}
