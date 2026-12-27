import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { verifyWithJwks } from "hono/jwt";
import { z } from "zod";
import type { Env } from "@/env";
import { alertsConfigured, fingerprint } from "./alerts";

const ref = z.string().regex(/^[a-f0-9]{16}$/);
const time = z.number().int().positive().max(8640000000000000);
const kinds = ["authentication", "membership", "credentials", "dns", "protection", "deletion", "dashboard", "failed"] as const;
const reportSchema = z.object({
	at: time,
	supabase: z.array(z.object({
		ref, role: z.union([ref, z.enum(["owner", "administrator", "developer", "read-only"])]), mfa: z.boolean(),
	})).min(1).max(20).nullable(),
	cloudflare: z.object({
		events: z.array(z.object({ ref, kind: z.enum(kinds), at: time })).max(100),
		overflow: z.boolean(),
	}).nullable(),
});
export type InfrastructureReport = z.infer<typeof reportSchema>;

const issuer = "https://token.actions.githubusercontent.com";
const workflow = "phaseoteam/Phaseo/.github/workflows/infrastructure-monitor.yml@refs/heads/main";
export const infrastructureRouter = new Hono<{ Bindings: Env }>();

infrastructureRouter.post("/security/infrastructure", bodyLimit({ maxSize: 16384 }), async c => {
	if (c.env.ENV !== "production") return c.body(null, 404);
	const token = c.req.header("authorization")?.match(/^Bearer ([\w.-]+)$/)?.[1];
	if (!token) return c.body(null, 401);
	const body = await c.req.text();
	try {
		const claims = await verifyWithJwks(token, {
			jwks_uri: issuer + "/.well-known/jwks",
			allowedAlgorithms: ["RS256"],
			verification: { iss: issuer, aud: "https://phaseo.app/api/internal/security/infrastructure#" + await fingerprint(body) },
		}, { redirect: "manual", signal: AbortSignal.timeout(5000) });
		if (!claims.exp || !claims.iat || claims.repository_id !== "1000745244" || claims.repository_owner_id !== "230313513" ||
			claims.ref !== "refs/heads/main" || claims.environment !== "production-database" ||
			claims.workflow_ref !== workflow || (claims.job_workflow_ref !== undefined && claims.job_workflow_ref !== workflow) ||
			!["schedule", "workflow_dispatch"].includes(String(claims.event_name))) return c.body(null, 403);
	} catch {
		return c.body(null, 401);
	}
	let raw: unknown;
	try {
		raw = JSON.parse(body);
	} catch {
		return c.body(null, 400);
	}
	const parsed = reportSchema.safeParse(raw);
	if (!parsed.success || Math.abs(Date.now() - parsed.data.at) > 300000) return c.body(null, 400);
	const ns = c.env.SECURITY_ALERTS;
	if (!ns || !alertsConfigured(c.env)) return c.body(null, 503);
	try {
		const result = await ns.get(ns.idFromName("infrastructure-monitor")).fetch("https://security.internal/infrastructure", {
			method: "POST", body: JSON.stringify(parsed.data),
		});
		return c.body(null, result.ok ? 202 : 503);
	} catch {
		return c.body(null, 503);
	}
});
