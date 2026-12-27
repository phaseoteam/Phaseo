import { createHash } from "node:crypto";
import { pathToFileURL } from "node:url";

const digest = value => createHash("sha256").update(value).digest("hex");
const endpoint = "https://phaseo.app/api/internal/security/infrastructure";

async function read(url, token) {
	if (!token) throw new Error("Missing credential");
	const response = await fetch(url, {
		headers: { Authorization: "Bearer " + token }, redirect: "error", signal: AbortSignal.timeout(12000),
	});
	if (!response.ok) throw new Error("Provider unavailable");
	return response.json();
}

export async function members(token) {
	const rows = await read("https://api.supabase.com/v1/organizations/ndhjdwzuhtwiuvaxnzhc/members", token);
	if (!Array.isArray(rows) || !rows.length || rows.length > 20) throw new Error("Unexpected membership");
	return rows.map(row => {
		if (typeof row.user_id !== "string" || !row.user_id || typeof row.role_name !== "string" ||
			!row.role_name || typeof row.mfa_enabled !== "boolean") throw new Error("Incomplete member");
		const role = row.role_name.toLowerCase();
		return {
			ref: digest(row.user_id).slice(0, 16),
			role: ["owner", "administrator", "developer", "read-only"].includes(role) ? role : digest(role).slice(0, 16),
			mfa: row.mfa_enabled,
		};
	}).sort((a, b) => a.ref.localeCompare(b.ref));
}

// Classify locally. Never forward provider text, request paths, actors or response bodies.
export function category(row) {
	const { type, result } = row.action;
	if (typeof type !== "string" || typeof result !== "string") throw new Error("Invalid action");
	const product = row.resource?.product ?? "";
	const key = [product, row.resource?.type, row.action.description, row.raw?.uri?.split("?")[0]].join(" ").toLowerCase();
	if (result !== "success") return "failed";
	if (/login|log.in|sign.in|password|two.factor|\bmfa\b|\b2fa\b/.test(key)) return "authentication";
	if (type === "view" || type === "read") return null;
	if (/member|invitation|permission|\biam\b|role|access.policy/.test(key)) return "membership";
	if (/token|api.key|credential|secret/.test(key)) return "credentials";
	if (/dns|nameserver|registrar/.test(key)) return "dns";
	if (/firewall|ruleset|waf|security|zero.trust|access/.test(key)) return "protection";
	if (type === "delete") return "deletion";
	if (row.actor?.context === "dash") return "dashboard";
	return null;
}

export async function audit(account, token, at) {
	if (!/^[a-f0-9]{32}$/.test(account)) throw new Error("Invalid account");
	const url = new URL("https://api.cloudflare.com/client/v4/accounts/" + account + "/logs/audit");
	url.searchParams.set("since", new Date(at - 7200000).toISOString());
	url.searchParams.set("before", new Date(at).toISOString());
	url.searchParams.set("limit", "1000");
	const events = new Map();
	for (let page = 0; page < 10; page++) {
		const res = await read(url, token);
		if (!res.success || !Array.isArray(res.result) || !res.result_info) throw new Error("Incomplete audit");
		for (const row of res.result) {
			const kind = category(row);
			if (!kind) continue;
			if (!row.id || !Number.isFinite(Date.parse(row.action.time))) throw new Error("Invalid event");
			const ref = digest(row.id).slice(0, 16);
			events.set(ref, { ref, kind, at: Date.parse(row.action.time) });
		}
		if (!res.result_info.cursor) return { events: [...events.values()].slice(0, 100), overflow: events.size > 100 };
		url.searchParams.set("cursor", res.result_info.cursor);
	}
	throw new Error("Audit pagination exceeded");
}

export async function run(env) {
	const at = Date.now();
	const [cloudflare, supabase] = await Promise.all([
		audit(env.CF_ACCOUNT_ID, env.CF_AUDIT_TOKEN, at).catch(() => null),
		members(env.SUPABASE_ACCESS_TOKEN).catch(() => null),
	]);
	const body = JSON.stringify({ at, cloudflare, supabase });
	const url = new URL(env.ACTIONS_ID_TOKEN_REQUEST_URL);
	url.searchParams.set("audience", endpoint + "#" + digest(body));
	const { value } = await read(url, env.ACTIONS_ID_TOKEN_REQUEST_TOKEN);
	if (!value) throw new Error("Missing workflow identity");
	const result = await fetch(endpoint, {
		method: "POST", redirect: "error", signal: AbortSignal.timeout(30000),
		headers: { Authorization: "Bearer " + value, "Content-Type": "application/json" }, body,
	});
	if (result.status !== 202) throw new Error("Report rejected");
	if (!cloudflare || cloudflare.overflow) console.error("Cloudflare audit coverage incomplete");
	if (!supabase) console.error("Supabase membership check failed");
	if (!cloudflare || !supabase || cloudflare.overflow) process.exitCode = 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
	run(process.env).catch(() => {
		console.error("Infrastructure monitor failed to submit its report");
		process.exitCode = 1;
	});
}
