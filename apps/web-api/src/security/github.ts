import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { z } from "zod";
import type { Env } from "@/env";
import { fingerprint, queueAlert } from "./alerts";

const events = new Map<string, string[]>([
	["organization", ["member_added", "member_removed", "member_invited", "renamed"]],
	["member", ["added", "removed", "edited"]],
	["membership", ["added", "removed"]],
	["team", ["created", "added_to_repository", "removed_from_repository", "edited", "deleted"]],
	["deploy_key", ["created", "deleted"]],
	["branch_protection_rule", ["created", "edited", "deleted"]],
	["repository_ruleset", ["created", "edited", "deleted"]],
	["repository", ["created", "renamed", "unarchived", "publicized", "privatized", "transferred", "deleted", "archived"]],
	["personal_access_token_request", ["created", "requested", "approved", "denied", "revoked"]],
]);

const payloadSchema = z.object({
	action: z.string(),
	organization: z.object({ login: z.string() }),
	sender: z.object({ login: z.string() }).optional(),
	repository: z.object({ full_name: z.string() }).optional(),
	member: z.object({ login: z.string() }).optional(),
	membership: z.object({ user: z.object({ login: z.string() }) }).optional(),
});

function label(value?: string) {
	return value && /^[a-zA-Z0-9_.\-/]{1,140}$/.test(value) ? value : "unknown";
}

export const githubSecurityRouter = new Hono<{ Bindings: Env }>();
githubSecurityRouter.post("/security/github", bodyLimit({ maxSize: 1024 * 1024 }), async c => {
	const secret = c.env.SECURITY_GITHUB_WEBHOOK_SECRET;
	if (!secret) return c.body(null, 404);
	const signature = c.req.header("x-hub-signature-256");
	if (!signature || !/^sha256=[a-f0-9]{64}$/.test(signature)) return c.body(null, 401);
	const body = await c.req.arrayBuffer();
	const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret),
		{ name: "HMAC", hash: "SHA-256" }, false, ["verify"]);
	const bytes = Uint8Array.from(signature.slice(7).match(/../g)!, hex => parseInt(hex, 16));
	if (!await crypto.subtle.verify("HMAC", key, bytes, body)) return c.body(null, 401);

	const event = c.req.header("x-github-event") ?? "";
	if (!events.has(event)) return c.body(null, 204);
	const raw = new TextDecoder().decode(body);
	let payload;
	try {
		payload = payloadSchema.parse(JSON.parse(raw));
	} catch {
		return c.body(null, 400);
	}
	if (payload.organization.login.toLowerCase() !== "phaseoteam") return c.body(null, 403);
	if (!events.get(event)?.includes(payload.action)) return c.body(null, 204);

	const account = payload.member?.login ?? payload.membership?.user.login;
	const message = [
		"GitHub " + event + " " + payload.action,
		"Actor " + label(payload.sender?.login),
		"Scope " + label(payload.repository?.full_name ?? payload.organization.login),
		account ? "Account " + label(account) : "",
		"Review the Phaseo organisation audit log.",
	].filter(Boolean).join("\n");
	try {
		// The signed body is stable on redelivery. The delivery ID header is unsigned.
		const queued = await queueAlert(c.env, "github/" + await fingerprint(raw), message, 86400);
		return c.body(null, queued ? 202 : 503);
	} catch {
		console.error("github_security_alert_enqueue_failed");
		return c.body(null, 503);
	}
});
