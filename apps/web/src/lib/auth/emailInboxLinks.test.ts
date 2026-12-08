import { describe, expect, it } from "vitest";
import { inboxLinksFor } from "./emailInboxLinks";

describe("inboxLinksFor", () => {
	it("opens Gmail on a search for the sender, for the right account, spam included", () => {
		const [link] = inboxLinksFor("Someone@Gmail.com");
		expect(link.provider).toBe("gmail");
		const url = new URL(link.href);
		expect(url.origin).toBe("https://mail.google.com");
		expect(url.searchParams.get("authuser")).toBe("Someone@Gmail.com");
		expect(decodeURIComponent(url.hash)).toBe("#search/from:noreply@phaseo.app in:anywhere newer_than:1d");
	});

	it("picks the provider for known consumer domains", () => {
		expect(inboxLinksFor("a@hotmail.co.uk").map((l) => l.provider)).toEqual(["outlook"]);
		expect(inboxLinksFor("a@ymail.com").map((l) => l.provider)).toEqual(["yahoo"]);
		expect(inboxLinksFor("a@pm.me").map((l) => l.provider)).toEqual(["proton"]);
		expect(inboxLinksFor("a@me.com").map((l) => l.provider)).toEqual(["icloud"]);
	});

	it("offers Gmail and Outlook for a custom domain", () => {
		expect(inboxLinksFor("dev@acme.io").map((l) => l.provider)).toEqual(["gmail", "outlook"]);
	});

	it("encodes the Yahoo keyword twice and the Proton sender once", () => {
		expect(inboxLinksFor("a@yahoo.com")[0].href).toBe(
			"https://mail.yahoo.com/d/search/keyword=from%253Anoreply%2540phaseo.app",
		);
		expect(inboxLinksFor("a@proton.me")[0].href).toBe("https://mail.proton.me/u/0/all-mail#from=noreply%40phaseo.app");
	});
});
