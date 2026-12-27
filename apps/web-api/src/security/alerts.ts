import { recordInfrastructure } from "./infrastructureState";
import type { Env } from "@/env";
import { emitLogs, telemetryConfig } from "../../../../packages/shared/observability/index.mjs";

type Channel = "discord" | "slack" | "email";
type Alert = {
	id: string;
	message: string;
	pending: Channel[];
	attempt: number;
	expires: number;
};

export async function fingerprint(value: string) {
	const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
	return Array.from(new Uint8Array(digest), b => b.toString(16).padStart(2, "0")).join("");
}

function channels(env: Env): Channel[] {
	const enabled: Channel[] = [];
	if (env.SECURITY_DISCORD_WEBHOOK) enabled.push("discord");
	if (env.SECURITY_SLACK_WEBHOOK) enabled.push("slack");
	if (env.SECURITY_ALERT_EMAIL) enabled.push("email");
	return enabled;
}

export function alertsConfigured(env: Env) {
	return Boolean(env.SECURITY_ALERTS && channels(env).length);
}

// Callers pass only fixed labels and pseudonymous identifiers. Never forward request bodies or headers.
export async function queueAlert(env: Env, key: string, message: string, ttlSeconds: number, countFailures = false) {
	const ns = env.SECURITY_ALERTS;
	if (!ns || !channels(env).length) return false;
	const id = ns.idFromName(await fingerprint(key));
	const result = await ns.get(id).fetch("https://security.internal/event", {
		method: "POST",
		body: JSON.stringify({ message, ttlSeconds, countFailures }),
	});
	if (!result.ok) throw new Error("Security alert enqueue failed");
	return true;
}

async function send(env: Env, channel: Channel, alert: Alert) {
	let url: URL;
	const headers: Record<string, string> = { "content-type": "application/json" };
	let body: object;
	if (channel === "email") {
		const apiKey = env.SECURITY_RESEND_API_KEY?.trim() || env.RESEND_API_KEY?.trim();
		if (!apiKey || !env.SECURITY_ALERT_EMAIL) throw new Error("Missing email configuration");
		url = new URL("https://api.resend.com/emails");
		headers.authorization = "Bearer " + apiKey;
		headers["Idempotency-Key"] = alert.id;
		body = { from: "Phaseo Security <security@phaseo.app>", to: [env.SECURITY_ALERT_EMAIL], subject: "Phaseo security alert", text: alert.message };
	} else {
		const discord = channel === "discord";
		url = new URL((discord ? env.SECURITY_DISCORD_WEBHOOK : env.SECURITY_SLACK_WEBHOOK) ?? "");
		const origin = discord ? "https://discord.com" : "https://hooks.slack.com";
		if (url.origin !== origin || url.username || url.password || !url.pathname.startsWith(discord ? "/api/webhooks/" : "/services/")) {
			throw new Error("Invalid security webhook");
		}
		body = discord
			? { content: alert.message, allowed_mentions: { parse: [] } }
			: { text: alert.message, mrkdwn: false, unfurl_links: false, unfurl_media: false };
	}
	// Workers supports manual and follow only. Reject redirects below without forwarding credentials.
	const response = await fetch(url, {
		method: "POST", headers, body: JSON.stringify(body), redirect: "manual", signal: AbortSignal.timeout(5000),
	});
	await response.body?.cancel();
	if (!response.ok) throw new Error("Delivery failed");
}

// One object per event, shared by all Worker regions. Keep the deduplication marker
// until expiry and persist retries before acknowledging the event.
export class SecurityAlert {
	constructor(private ctx: DurableObjectState, private env: Env) {}

	async fetch(request: Request) {
		const path = new URL(request.url).pathname;
		if (path === "/infrastructure") {
			await recordInfrastructure(this.ctx, await request.json(), (key, message, ttl) => queueAlert(this.env, key, message, ttl));
			return new Response(null, { status: 204 });
		}
		if (path === "/roster") {
			const { at, refs } = await request.json<{ at: number; refs: string[] }>();
			await this.ctx.blockConcurrencyWhile(async () => {
				const storage = this.ctx.storage;
				const prior = await storage.get<{ at: number; refs: string[] }>("roster");
				if (prior && prior.at >= at) return;
				const added = refs.filter(ref => !prior?.refs.includes(ref));
				const removed = prior?.refs.filter(ref => !refs.includes(ref)) ?? [];
				if (!prior || added.length || removed.length) {
					const message = [
						prior ? "Platform admin access changed." : "Verify initial platform admin list.",
						added.length ? (prior ? "Added " : "Current ") + added.join(", ") : "",
						removed.length ? "Removed " + removed.join(", ") : "",
						refs.length ? "" : "No platform admins remain.",
						"Check account references against approved access.",
					].filter(Boolean).join(" ");
					if (!await queueAlert(this.env, "roster/" + at, message, 86400)) throw new Error("Roster alert unavailable");
				}
				await storage.put("roster", { at, refs });
			});
			return new Response(null, { status: 204 });
		}
		const { message, ttlSeconds, countFailures } = await request.json<{ message: string; ttlSeconds: number; countFailures?: boolean }>();
		const now = Date.now();
		await this.ctx.storage.transaction(async tx => {
			const existing = await tx.get<Alert>("alert");
			if (existing && existing.expires > now) return;
			if (countFailures) {
				const previous = await tx.get<{ count: number; until: number }>("failures");
				const window = previous && previous.until > now ? previous : { count: 0, until: now + 600_000 };
				if (++window.count < 5) {
					await tx.put("failures", window);
					await tx.setAlarm(window.until);
					return;
				}
				await tx.delete("failures");
			}
			const id = crypto.randomUUID();
			const alert: Alert = {
				id, pending: channels(this.env), attempt: 0, expires: now + ttlSeconds * 1000,
				message: ["Phaseo security alert (" + this.env.ENV + ")", message, new Date(now).toISOString(), "Reference " + id].join("\n"),
			};
			await tx.put("alert", alert);
			await tx.setAlarm(now);
		});
		return new Response(null, { status: 202 });
	}

	async alarm() {
		const storage = this.ctx.storage;
		const monitor = await storage.get<{ at: number }>("infrastructure");
		if (monitor) {
			await this.ctx.blockConcurrencyWhile(async () => {
				const latest = await storage.get<{ at: number }>("infrastructure");
				if (!latest || latest.at + 7200000 > Date.now()) return;
				await queueAlert(this.env, "infra/missing", "Infrastructure monitor has stopped reporting. Check GitHub Actions and Web API availability.", 21600);
				await storage.setAlarm(Date.now() + 21600000);
			});
			return;
		}
		const alert = await storage.transaction(async tx => {
			const failures = await tx.get<{ until: number }>("failures");
			if (failures && failures.until <= Date.now()) await tx.delete("failures");
			const current = await tx.get<Alert>("alert");
			if (current && current.expires > Date.now()) return current;
			if (current) await tx.delete("alert");
			return undefined;
		});
		if (!alert) return;
		const results = await Promise.allSettled(alert.pending.map(channel => send(this.env, channel, alert)));
		const failed = alert.pending.filter((_, i) => results[i].status === "rejected");
		const retryMs = [30_000, 120_000, 300_000][alert.attempt];
		const retry = failed.length > 0 && retryMs !== undefined;
		if (failed.length) console.error("security_alert_delivery_failed", { id: alert.id, failed, retry });
		await storage.transaction(async tx => {
			if ((await tx.get<Alert>("alert"))?.id !== alert.id) return;
			await tx.put("alert", { ...alert, attempt: alert.attempt + 1, pending: retry ? failed : [], message: retry ? alert.message : "" });
			await tx.setAlarm(retry ? Math.min(Date.now() + retryMs, alert.expires) : alert.expires);
		});
		await emitLogs(telemetryConfig(this.env, "phaseo-web-api"), [{
			event_name: "security.alert.delivery", alert_id: alert.id, attempt: alert.attempt + 1,
			outcome: retry ? "retry" : failed.length ? "failed" : "delivered", failed_channels: failed.join(","),
			actionable: failed.length > 0 && !retry,
		}]);
	}
}
