import {
	C8sVerifyError, createPublishedClient, initVerifier, type TdxCollateral,
} from "@confidential.ai/c8s-verify";
import wasm from "@confidential.ai/c8s-verify/wasm/attestation_wasm_bg.wasm";
import { CONFIDENTIAL_AI_CONFIG } from "./config";

const decode = (encoded: string) => Uint8Array.from(atob(encoded), c => c.charCodeAt(0));

// Only the chip family and CA selector come from the quote. The verifier checks
// Intel signatures, expiration and revocation independently of this relay.
async function collateral(error: unknown, signal: AbortSignal): Promise<TdxCollateral> {
	const missing = [error, error instanceof Error && error.cause]
		.find(e => e instanceof C8sVerifyError && e.code === "collateral_required");
	const urls = missing instanceof C8sVerifyError && missing.details.missing;
	if (!Array.isArray(urls)) throw error;
	const query = urls.join(" ");
	const fmspc = query.match(/[?&]fmspc=([a-f0-9]{12})\b/i)?.[1];
	const ca = query.match(/[?&]ca=(platform|processor)\b/i)?.[1] ?? "platform";
	if (!fmspc) throw error;
	const url = new URL("https://confidential.ai/api/try/tdx-collateral");
	url.search = new URLSearchParams({ fmspc, ca }).toString();
	const response = await fetch(url, { signal, redirect: "manual" });
	if (!response.ok) throw new Error("confidential_ai_collateral_unavailable");
	const data = await response.json<Record<string, string>>();
	return {
		tcbInfo: decode(data.tcbInfoB64),
		tcbInfoIssuerChain: data.tcbInfoIssuerChain,
		qeIdentity: decode(data.qeIdentityB64),
		qeIdentityIssuerChain: data.qeIdentityIssuerChain,
		pckCrl: decode(data.pckCrlB64),
		pckCrlIssuerChain: data.pckCrlIssuerChain,
		rootCaCrl: decode(data.rootCaCrlB64),
	};
}

export async function attest(taImages: string, operatorKeys: string) {
	await initVerifier(wasm);
	const signal = AbortSignal.timeout(30_000);
	let tdxCollateral: TdxCollateral | undefined;
	let taCollateral: { tdxCollateral: TdxCollateral } | undefined;
	// The Trust Authority and router may require different Intel collateral.
	for (let attempt = 0; ; attempt++) {
		try {
			const client = createPublishedClient({
				baseUrl: CONFIDENTIAL_AI_CONFIG.baseUrl, platform: "tdx",
				taImages, operatorKeys, requireFreshness: true,
				tdxTcbStatuses: ["UpToDate"], tdxCollateral, taCollateral,
				fetch: (url, init) => fetch(url, { ...init, redirect: "manual", signal }),
			});
			const session = await client.connect({ shareable: true });
			try {
				if (!session.attestation.reportDataMatch || session.attestation.tdxTcb?.status !== "UpToDate") {
					throw new Error("confidential_ai_attestation_failed");
				}
				return session.share();
			} finally {
				session.close();
			}
		} catch (error) {
			if (attempt >= 2) throw error;
			if (tdxCollateral) taCollateral = { tdxCollateral };
			tdxCollateral = await collateral(error, signal);
		}
	}
}
