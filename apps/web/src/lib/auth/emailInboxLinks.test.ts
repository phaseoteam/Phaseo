import { describe, expect, it } from "vitest";
import { consumerProvider, inboxLinks, providersFromMxHosts } from "./emailInboxLinks";
import { lookupMailProviders } from "@/lib/server/mailProviderLookup";

describe("consumerProvider", () => {
	it("names the webmail for known consumer domains", () => {
		expect(consumerProvider("Someone@Gmail.com")).toBe("gmail");
		expect(consumerProvider("a@hotmail.co.uk")).toBe("outlook");
		expect(consumerProvider("a@ymail.com")).toBe("yahoo");
		expect(consumerProvider("a@pm.me")).toBe("proton");
		expect(consumerProvider("a@me.com")).toBe("icloud");
	});

	it("leaves custom domains to the MX lookup", () => {
		expect(consumerProvider("dev@acme.io")).toBeNull();
	});
});

describe("providersFromMxHosts", () => {
	it("recognises Google Workspace and Microsoft 365", () => {
		expect(providersFromMxHosts(["aspmx.l.google.com.", "alt1.aspmx.l.google.com."])).toEqual(["gmail"]);
		expect(providersFromMxHosts(["smtp.google.com."])).toEqual(["gmail"]);
		expect(providersFromMxHosts(["acme-io.mail.protection.outlook.com."])).toEqual(["outlook-work"]);
	});

	it("recognises Proton, iCloud, Zoho and Fastmail", () => {
		expect(providersFromMxHosts(["mail.protonmail.ch."])).toEqual(["proton"]);
		expect(providersFromMxHosts(["mx01.mail.icloud.com."])).toEqual(["icloud"]);
		expect(providersFromMxHosts(["mx.zoho.eu."])).toEqual(["zoho"]);
		expect(providersFromMxHosts(["in1-smtp.messagingengine.com."])).toEqual(["fastmail"]);
	});

	it("returns nothing for a mail server it doesn't know, and ignores look-alike hosts", () => {
		expect(providersFromMxHosts(["mail.acme.io."])).toEqual([]);
		expect(providersFromMxHosts(["evilgoogle.com."])).toEqual([]);
	});
});

describe("inboxLinks", () => {
	it("opens Gmail on a search for the sender, for the right account, spam included", () => {
		const [link] = inboxLinks(["gmail"], "Someone@Gmail.com");
		const url = new URL(link.href);
		expect(url.origin).toBe("https://mail.google.com");
		expect(url.searchParams.get("authuser")).toBe("Someone@Gmail.com");
		expect(decodeURIComponent(url.hash)).toBe("#search/from:noreply@phaseo.app in:anywhere newer_than:1d");
		expect(link.logo).toBe("/logos/gmail.svg");
	});

	it("sends personal Outlook to outlook.live.com and Microsoft 365 to outlook.office.com", () => {
		expect(inboxLinks(["outlook"], "a@outlook.com")[0].href).toBe("https://outlook.live.com/mail/0/");
		expect(inboxLinks(["outlook-work"], "a@acme.io")[0].href).toBe("https://outlook.office.com/mail/");
	});

	it("has a logo file for every provider", async () => {
		const { existsSync } = await import("node:fs");
		const { resolve } = await import("node:path");
		const all = ["gmail", "outlook", "outlook-work", "yahoo", "proton", "icloud", "zoho", "fastmail"] as const;
		for (const link of inboxLinks([...all], "a@example.com")) {
			expect(existsSync(resolve(__dirname, "../../../public", `.${link.logo}`)), link.logo).toBe(true);
		}
	});

	it("encodes the Yahoo keyword twice and the Proton sender once", () => {
		expect(inboxLinks(["yahoo"], "a@yahoo.com")[0].href).toBe(
			"https://mail.yahoo.com/d/search/keyword=from%253Anoreply%2540phaseo.app",
		);
		expect(inboxLinks(["proton"], "a@proton.me")[0].href).toBe("https://mail.proton.me/u/0/all-mail#from=noreply%40phaseo.app");
	});
});

describe("lookupMailProviders", () => {
	const dnsAnswer = (data: string[]) => async () =>
		new Response(JSON.stringify({ Status: 0, Answer: data.map((d) => ({ type: 15, data: d })) }));

	it("reads MX answers", async () => {
		await expect(lookupMailProviders("acme.io", dnsAnswer(["1 aspmx.l.google.com."]))).resolves.toEqual(["gmail"]);
	});

	it("returns null when the lookup fails or the domain is invalid, so the caller falls back", async () => {
		await expect(lookupMailProviders("acme.io", async () => new Response("", { status: 502 }))).resolves.toBeNull();
		await expect(lookupMailProviders("acme.io", async () => { throw new Error("offline"); })).resolves.toBeNull();
		await expect(lookupMailProviders("not a domain", dnsAnswer([]))).resolves.toBeNull();
	});
});
