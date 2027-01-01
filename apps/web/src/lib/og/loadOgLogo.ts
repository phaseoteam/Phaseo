import { resolveLogo } from "@/lib/logos";

// Satori fetches remote <img> sources during rendering. Keep those requests
// off the public origin, and let the card render without a missing lab logo.
export async function loadOgLogo(logoId?: string): Promise<string | undefined> {
	if (!logoId) return;
	const { src } = resolveLogo(logoId, { variant: "auto", theme: "light", fallbackToColor: true });
	if (!src?.startsWith("/") || src.startsWith("//") || src.includes("\\")) return;

	const controller = new AbortController();
	const timeout = setTimeout(() => controller.abort(), 1000);
	try {
		const runtime = "cloudflare:workers";
		const workers: typeof import("cloudflare:workers") | null = await import(/* @vite-ignore */ runtime).catch(() => null);
		const assets = workers?.env.ASSETS;
		const origin = assets ? "https://assets.invalid" : process.env.PUBLIC_WEBSITE_URL ?? process.env.WEBSITE_URL ?? "http://localhost:3100";
		const request = new Request(new URL(src, origin), { signal: controller.signal });
		const response = await (assets ? assets.fetch(request) : fetch(request));
		const type = response.headers.get("content-type")?.split(";")[0];
		if (!response.ok || !type?.startsWith("image/")) return;
		return `data:${type};base64,${Buffer.from(await response.arrayBuffer()).toString("base64")}`;
	} catch {
		return undefined;
	} finally {
		clearTimeout(timeout);
	}
}
