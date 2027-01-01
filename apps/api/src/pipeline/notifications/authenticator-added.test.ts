import { describe, expect, it } from "vitest";
import { renderAuthenticatorAddedEmail } from "./authenticator-added";

describe("renderAuthenticatorAddedEmail", () => {
	it("names the authenticator and says what to do if it wasn't them", () => {
		const email = renderAuthenticatorAddedEmail({ factor_name: "Work phone" });
		expect(email.subject).toBe("An authenticator app was added to your Phaseo account");
		expect(email.text).toContain('("Work phone")');
		expect(email.text).toContain("If this wasn't you");
		expect(email.html).toContain("https://phaseo.app/settings/account/mfa");
	});

	it("escapes the name, which the person (or someone else) chose", () => {
		const email = renderAuthenticatorAddedEmail({ factor_name: "<script>x</script>" });
		expect(email.html).not.toContain("<script>");
		expect(email.html).toContain("&lt;script&gt;");
	});

	it("reads fine without a name", () => {
		expect(renderAuthenticatorAddedEmail({}).text).toContain("An authenticator app was just added");
	});
});
