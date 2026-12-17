import { loadByokKey } from "@/providers/byok";
import { applyByokServiceFee } from "@pipeline/pricing/byok-fee";

type BillingSession = {
	session_id?: string;
	workspace_id?: string;
	metadata?: Record<string, unknown> | null;
};

// Creation overwrites caller metadata. Bind the reference to the generated
// session ID so even legacy client metadata cannot opt into BYOK pricing.
export function realtimeKeyId(session: BillingSession) {
	const ref = session.metadata?.realtime_credential as { session?: string; id?: string } | undefined;
	return session.session_id && ref?.session === session.session_id && typeof ref.id === "string" && ref.id
		? ref.id : null;
}

export async function realtimeProviderKey(session: BillingSession & { workspace_id: string; provider: string },
	managed: () => string) {
	const id = realtimeKeyId(session);
	if (!id) return managed();
	const result = await loadByokKey({
		workspaceId: session.workspace_id, providerId: session.provider,
		metaList: [{ id, providerId: session.provider, fingerprintSha256: "", keyVersion: null, alwaysUse: true }],
	});
	if (!result?.key) throw new Error("realtime_customer_key_unavailable");
	return result.key;
}

export async function realtimeCharge(session: BillingSession, pricedUsage: Record<string, unknown>, baseCostNanos: number) {
	if (!realtimeKeyId(session) || !baseCostNanos) return { pricedUsage, totalNanos: baseCostNanos };
	if (!session.workspace_id) throw new Error("realtime_workspace_missing");
	return applyByokServiceFee({
		workspaceId: session.workspace_id, idempotencyKey: "realtime:" + session.session_id,
		isByok: true, baseCostNanos,
		// A provider invoice may set a higher floor than the local card.
		pricedUsage: { ...pricedUsage, pricing: { ...(pricedUsage.pricing as object), total_nanos: baseCostNanos } },
	});
}
