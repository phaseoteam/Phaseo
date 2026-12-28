import { isMoonshot } from "./quirks";

// Fetch combines repeated nonce headers with commas. Kimi requires one value.
export function signatureRequestHeaders(provider: string, nonce?: string | null): Record<string, string> {
	return isMoonshot(provider) && nonce && !nonce.includes(",") ? { "X-Msh-Request-Nonce": nonce } : {};
}

export function withMoonshotSignature(response: Response, provider: string, upstream: Response, nonce?: string | null): Response {
	if (!nonce || nonce.includes(",") || !isMoonshot(provider) || !response.ok) return response;
	const signature = upstream.headers.get("Msh-Request-Signature");
	const timestamp = upstream.headers.get("Msh-Request-Timestamp");
	if (!signature || !timestamp) return response;
	const headers = new Headers(response.headers);
	headers.set("Msh-Request-Signature", signature);
	headers.set("Msh-Request-Timestamp", timestamp);
	return new Response(response.body, { headers, status: response.status, statusText: response.statusText });
}
