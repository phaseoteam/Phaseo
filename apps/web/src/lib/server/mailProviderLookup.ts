// Which webmail a custom email domain uses, from its MX records (DNS over HTTPS). Only the
// domain is sent, never the address. Used by the "Check your email" step's inbox buttons.
import { providersFromMxHosts, type InboxProvider } from "@/lib/auth/emailInboxLinks";

const DOH_URL = "https://cloudflare-dns.com/dns-query";
const DOMAIN_PATTERN = /^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/;

type FetchLike = (input: string, init: RequestInit) => Promise<Response>;

/**
 * The providers behind a domain's mail servers: [] when none is recognised, null when the
 * lookup failed (the caller falls back to Gmail and Outlook).
 */
export async function lookupMailProviders(domain: string, fetcher: FetchLike = fetch): Promise<InboxProvider[] | null> {
	const name = domain.trim().toLowerCase();
	if (!DOMAIN_PATTERN.test(name)) return null;
	try {
		const response = await fetcher(`${DOH_URL}?name=${encodeURIComponent(name)}&type=MX`, {
			headers: { accept: "application/dns-json" },
			signal: AbortSignal.timeout(3000),
		});
		if (!response.ok) return null;
		const body = (await response.json()) as { Status?: number; Answer?: Array<{ type?: number; data?: string }> };
		if (body.Status !== 0) return null;
		// MX answers (type 15) read "10 aspmx.l.google.com.".
		const hosts = (body.Answer ?? [])
			.filter((answer) => answer.type === 15 && typeof answer.data === "string")
			.map((answer) => String(answer.data).trim().split(/\s+/).pop() ?? "");
		return providersFromMxHosts(hosts);
	} catch {
		return null;
	}
}
