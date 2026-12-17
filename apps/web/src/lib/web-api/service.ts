// Same-zone global fetch bypasses Worker routes and hits the DNS origin.
export async function fetchWebApi(url: string, init: RequestInit): Promise<Response> {
	if (process.env.NODE_ENV !== "development" && typeof window === "undefined") {
		const workers = await import(/* @vite-ignore */ "cloudflare:workers").catch(() => null);
		const service = workers?.env.WEB_API;
		if (service) return service.fetch(url, init);
	}
	return fetch(url, init);
}
