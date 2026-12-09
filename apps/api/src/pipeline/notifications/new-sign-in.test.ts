import { describe, expect, it } from "vitest";
import { renderNewSignInEmail } from "./new-sign-in";

describe("renderNewSignInEmail", () => {
	it("names the browser, place and time, and links to the Sessions page", () => {
		const email = renderNewSignInEmail({ device: "Safari/macOS", country: "FR", city: "Paris", signed_in_at: "2026-12-09T18:00:00Z" });
		expect(email.subject).toBe("New sign-in to your Phaseo account");
		expect(email.text).toContain("Safari on macOS near Paris, France");
		expect(email.text).toContain("9 Dec 2026, 18:00 UTC");
		expect(email.html).toContain("https://phaseo.app/settings/account/sessions");
	});

	it("reads fine with nothing known about the browser", () => {
		const email = renderNewSignInEmail({ device: "Other/Other" });
		expect(email.text).toContain("new sign-in to your Phaseo account from a new browser.");
		expect(email.text).not.toContain("near");
	});

	it("escapes what the browser reported", () => {
		const email = renderNewSignInEmail({ device: "Chrome/Windows", country: "GB", city: "<img src=x>" });
		expect(email.html).not.toContain("<img");
		expect(email.html).toContain("&lt;img src=x&gt;");
	});
});
