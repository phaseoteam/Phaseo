import { createFileRoute } from "@tanstack/react-router";
import { notFound } from "@/lib/navigation";
import { settingsFlagQuery } from "@/features/settings/settings.functions";

// Connections (connected MCP servers) are behind the mcp_connections Statsig gate.
export const Route = createFileRoute("/{-$locale}/_dashboard/settings/connections")({
	beforeLoad: async ({ context }) => {
		if (!(await context.queryClient.ensureQueryData(settingsFlagQuery("mcpConnections", { safe: true })))) notFound();
	},
});
