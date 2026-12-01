/**
 * The logo id for a gateway provider id in settings: trimmed and lower-cased, with any Bedrock id shown as Amazon
 * Bedrock. An empty id gets the fallback logo.
 */
export function getProviderLogoId(providerId: string, fallback = "cloudflare"): string {
	const normalized = String(providerId ?? "").trim().toLowerCase();
	if (!normalized) return fallback;
	if (normalized.includes("bedrock")) return "amazon-bedrock";
	return normalized;
}
