// Same-zone global fetch bypasses Worker routes and hits the DNS origin.
export async function fetchWebApi(url: string, init: RequestInit): Promise<Response> {
	if (process.env.NODE_ENV !== "development" && typeof window === "undefined") {
		// Keep the runtime-only module out of browser import analysis in Vite.
		const runtime = "cloudflare:workers";
		const workers: typeof import("cloudflare:workers") | null = await import(/* @vite-ignore */ runtime).catch(() => null);
		const service = workers?.env.WEB_API;
		if (service) return service.fetch(url, init);
	}
	return fetch(url, init);
}
