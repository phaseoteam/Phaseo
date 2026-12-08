// Links that open someone's webmail on the confirmation email ("Check your email" step).
// Where the provider supports search in the URL, the link searches for our sender (including
// spam) so the email is the first thing they see.

/** Supabase Auth's sender (Authentication > Emails > SMTP Settings). */
export const AUTH_EMAIL_SENDER = "noreply@phaseo.app";

export type InboxProvider = "gmail" | "outlook" | "yahoo" | "proton" | "icloud";

export type InboxLink = { provider: InboxProvider; label: string; href: string; logo?: string };

/** Logos in public/logos (from Wikimedia Commons); the other providers show the label alone. */
const LOGOS: Partial<Record<InboxProvider, string>> = {
	gmail: "/logos/gmail.svg",
	outlook: "/logos/outlook.svg",
};

const LABELS: Record<InboxProvider, string> = {
	gmail: "Gmail",
	outlook: "Outlook",
	yahoo: "Yahoo Mail",
	proton: "Proton Mail",
	icloud: "iCloud Mail",
};

const DOMAINS: Record<string, InboxProvider> = {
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
};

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
		case "yahoo":
			// Yahoo decodes the keyword twice.
			return `https://mail.yahoo.com/d/search/keyword=${encodeURIComponent(encodeURIComponent(`from:${sender}`))}`;
		case "proton":
			return `https://mail.proton.me/u/0/all-mail#from=${encodeURIComponent(sender)}`;
		case "icloud":
			return "https://www.icloud.com/mail/";
	}
}

/**
 * The webmail buttons for an address: its own provider when the domain is a known consumer
 * one, otherwise Gmail and Outlook (most custom domains run on Google Workspace or Microsoft 365).
 */
export function inboxLinksFor(email: string, sender: string = AUTH_EMAIL_SENDER): InboxLink[] {
	const domain = email.trim().toLowerCase().split("@")[1] ?? "";
	const known = DOMAINS[domain];
	const providers: InboxProvider[] = known ? [known] : ["gmail", "outlook"];
	return providers.map((provider) => ({
		provider,
		label: LABELS[provider],
		href: hrefFor(provider, email.trim(), sender),
		logo: LOGOS[provider],
	}));
}
