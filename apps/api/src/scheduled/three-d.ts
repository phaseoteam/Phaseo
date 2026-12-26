import { reconcileThreeD } from "@core/three-d-jobs";
import type { createJobObserver } from "@/observability/jobs";
import { clearRuntime, configureRuntime, type GatewayBindings } from "@/runtime/env";

export function runThreeDReconciliation(env: GatewayBindings, jobs: ReturnType<typeof createJobObserver>) {
	const pollingEnabled = Boolean(env.OPENROUTER_API_KEY);
	return jobs.run("three_d_reconciliation", async () => {
		configureRuntime(env);
		try { await reconcileThreeD(pollingEnabled); } finally { clearRuntime(); }
	}, true, pollingEnabled ? undefined : "provider_polling_unavailable");
}
