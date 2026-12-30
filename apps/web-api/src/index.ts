import { sampleDatabaseMemory } from "@/scheduled/database-memory";
import { monitorAdmins } from "@/security/roster";
export { SecurityAlert } from "./security/alerts";
export { ProviderPriceSchedule } from "./routes/account/provider-price-schedule";
import { Hono } from "hono";
import { HTTPException } from "hono/http-exception";
import { platformObservability } from "@/observability";
import { refuseOAuthClientWrites } from "@/auth/oauthClientWrites";
import { WorkspaceRestrictedError, workspaceRestrictedResponse, WorkspaceStatusUnavailableError, workspaceStatusUnavailableResponse } from "@/auth/restrictedWorkspace";
import { flushSupabaseEgress, runWithEgressRoute } from "@/data/supabase";
import type { Env } from "@/env";
import { accountRouter } from "@/routes/account";
import { internalRouter } from "@/routes/internal";
import { chatRouter } from "@/routes/chat";
import { publicRouter } from "@/routes/public";
import { frontendRouter } from "@/routes/frontend";
import { frontendCreditAvailabilityRouter } from "@/routes/frontend-credit-availability";
import { frontendProfileAvatarsRouter } from "@/routes/frontend-profile-avatars";
import { scimRouter } from "@/scim/router";
import { handleProviderCatalogScheduledEvent } from "@/scheduled/provider-catalog";
import { handleSlackAgentChargesScheduledEvent } from "@/scheduled/slack-agent-charges";
import { handleGrowthScheduledEvent } from "@/scheduled/growth";
import { handleConnectChargesScheduledEvent } from "@/scheduled/connect-charges";

const app = new Hono<{ Bindings: Env }>();

app.use("*", platformObservability);
// Counts Supabase response bytes per route (private.supabase_egress_meter) to find egress drivers.
app.use("*", async (c, next) => {
	const handler = [...c.req.matchedRoutes].reverse().find((route) => route.method !== "ALL");
	await runWithEgressRoute(`${c.req.method} ${handler?.path ?? "(unmatched)"}`, next);
	try { c.executionCtx.waitUntil(flushSupabaseEgress(c.env)); } catch { /* no execution context in tests */ }
});
// Before every route: an OAuth client's token may write only what oauthClientWrites allows.
app.use("/api/*", refuseOAuthClientWrites);

app.route("/api/_web", publicRouter);
app.route("/api/account", accountRouter);
app.route("/api/internal", internalRouter);
app.route("/api/chat", chatRouter);
app.route("/api/_web", frontendRouter);
app.route("/api/_web", frontendCreditAvailabilityRouter);
app.route("/api/_web", frontendProfileAvatarsRouter);
app.route("/scim/v2", scimRouter);

app.notFound((c) => c.json({ error: "not_found" }, 404));
// Restricted mode: the actions it refuses throw these, wherever the route calls the check.
app.onError((error, c) => {
	if (error instanceof WorkspaceRestrictedError) return workspaceRestrictedResponse(c);
	if (error instanceof WorkspaceStatusUnavailableError) return workspaceStatusUnavailableResponse(c);
	// Otherwise as Hono's default handler.
	if (error instanceof HTTPException) return error.getResponse();
	console.error(error);
	return c.text("Internal Server Error", 500);
});

export default Object.assign(app, {
	async scheduled(event: ScheduledController, env: Env, executionCtx: ExecutionContext): Promise<void> {
		executionCtx.waitUntil(sampleDatabaseMemory(env));
		await runWithEgressRoute(`scheduled ${event.cron}`, () => Promise.all([
			handleProviderCatalogScheduledEvent(event, env, executionCtx),
			handleSlackAgentChargesScheduledEvent(event, env),
			handleConnectChargesScheduledEvent(event, env),
			handleGrowthScheduledEvent(event, env),
			monitorAdmins(event, env),
		]));
		executionCtx.waitUntil(flushSupabaseEgress(env));
	},
});
