// Links that open someone's webmail on the confirmation email ("Check your email" step).
// The provider comes from the address: known consumer domains directly, other domains from
// their MX records (lookupInboxProviders, server side). Where the provider supports search in
// the URL, the link searches for our sender (including spam) so the email is the first thing
// they see.

/** Supabase Auth's sender (Authentication > Emails > SMTP Settings). */
export const AUTH_EMAIL_SENDER = "noreply@phaseo.app";

export type InboxProvider =
	| "gmail"
	| "outlook"
	| "outlook-work"
	| "yahoo"
	| "proton"
	| "icloud"
	| "zoho"
	| "fastmail";

export type InboxLink = { provider: InboxProvider; label: string; href: string; logo: string };

const LABELS: Record<InboxProvider, string> = {
	gmail: "Gmail",
	outlook: "Outlook",
	"outlook-work": "Outlook",
	yahoo: "Yahoo Mail",
	proton: "Proton Mail",
	icloud: "iCloud Mail",
	zoho: "Zoho Mail",
	fastmail: "Fastmail",
};

/**
 * Logos in public/logos: Wikimedia Commons for Gmail, Outlook, Proton, iCloud and Fastmail;
 * Simple Icons (CC0) in brand colours for Yahoo and Zoho, whose Commons files are wordmarks.
 */
const LOGOS: Record<InboxProvider, string> = {
	gmail: "/logos/gmail.svg",
	outlook: "/logos/outlook.svg",
	"outlook-work": "/logos/outlook.svg",
	yahoo: "/logos/yahoo-mail.svg",
	proton: "/logos/proton-mail.svg",
	icloud: "/logos/icloud-mail.svg",
	zoho: "/logos/zoho-mail.svg",
	fastmail: "/logos/fastmail.svg",
};

const CONSUMER_DOMAINS: Record<string, InboxProvider> = {
	"gmail.com": "gmail",
	"googlemail.com": "gmail",
	"outlook.com": "outlook",
	"hotmail.com": "outlook",
	"hotmail.co.uk": "outlook",
	"live.com": "outlook",
	"live.co.uk": "outlook",
	"msn.com": "outlook",
	"yahoo.com": "yahoo",
	"yahoo.co.uk": "yahoo",
	"ymail.com": "yahoo",
	"proton.me": "proton",
	"protonmail.com": "proton",
	"pm.me": "proton",
	"icloud.com": "icloud",
	"me.com": "icloud",
	"mac.com": "icloud",
	"zoho.com": "zoho",
	"fastmail.com": "fastmail",
};

/** Mail-server host suffixes (from MX records) and the webmail behind them. */
const MX_SUFFIXES: Array<[string, InboxProvider]> = [
	["google.com", "gmail"],
	["googlemail.com", "gmail"],
	["mail.protection.outlook.com", "outlook-work"],
	["protonmail.ch", "proton"],
	["proton.me", "proton"],
	["mail.icloud.com", "icloud"],
	["yahoodns.net", "yahoo"],
	["zoho.com", "zoho"],
	["zoho.eu", "zoho"],
	["messagingengine.com", "fastmail"],
];

/**
 * When a domain's mail provider is unknown (self-hosted, a filtering service in front, or the
 * lookup failed), most custom domains are one of these.
 */
export const FALLBACK_PROVIDERS: InboxProvider[] = ["gmail", "outlook-work"];

export function emailDomain(email: string): string {
	return email.trim().toLowerCase().split("@")[1] ?? "";
}

/** The provider for a known consumer domain (gmail.com, outlook.com...), or null. */
export function consumerProvider(email: string): InboxProvider | null {
	return CONSUMER_DOMAINS[emailDomain(email)] ?? null;
}

/** The providers behind a domain's MX hosts: [] when none is recognised (self-hosted, etc.). */
export function providersFromMxHosts(hosts: string[]): InboxProvider[] {
	const found = new Set<InboxProvider>();
	for (const raw of hosts) {
		const host = raw.trim().toLowerCase().replace(/\.$/, "");
		for (const [suffix, provider] of MX_SUFFIXES) {
			if (host === suffix || host.endsWith(`.${suffix}`)) found.add(provider);
		}
	}
	return [...found];
}

function hrefFor(provider: InboxProvider, email: string, sender: string): string {
	switch (provider) {
		case "gmail": {
			// authuser picks the signed-in Google account for this address; in:anywhere covers spam.
			const query = `from:${sender} in:anywhere newer_than:1d`;
			return `https://mail.google.com/mail/u/?authuser=${encodeURIComponent(email)}#search/${encodeURIComponent(query)}`;
		}
		case "outlook":
			// Outlook on the web has no search URL; open the inbox.
			return "https://outlook.live.com/mail/0/";
		case "outlook-work":
			// Microsoft 365 (work and school) accounts sign in on outlook.office.com.
			return "https://outlook.office.com/mail/";
		case "yahoo":
			// Yahoo decodes the keyword twice.
			return `https://mail.yahoo.com/d/search/keyword=${encodeURIComponent(encodeURIComponent(`from:${sender}`))}`;
		case "proton":
			return `https://mail.proton.me/u/0/all-mail#from=${encodeURIComponent(sender)}`;
		case "icloud":
			return "https://www.icloud.com/mail/";
		case "zoho":
			return "https://mail.zoho.com/zm/";
		case "fastmail":
			return "https://app.fastmail.com/mail/Inbox/";
	}
}

export function inboxLinks(providers: InboxProvider[], email: string, sender: string = AUTH_EMAIL_SENDER): InboxLink[] {
	return providers.map((provider) => ({
		provider,
		label: LABELS[provider],
		href: hrefFor(provider, email.trim(), sender),
		logo: LOGOS[provider],
	}));
}
