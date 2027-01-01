// Email to a person when an authenticator app is added to their account (queued by a trigger on
// auth.mfa_factors, private.enqueue_authenticator_added_email). A new authenticator can't confirm
// "Confirm it's you" for its first day, so this email is the owner's chance to notice one they
// didn't add before it can be used.

function escapeHtml(value: string): string {
	return value
		.replaceAll("&", "&amp;")
		.replaceAll("<", "&lt;")
		.replaceAll(">", "&gt;")
		.replaceAll("\"", "&quot;")
		.replaceAll("'", "&#39;");
}

export function renderAuthenticatorAddedEmail(payload: Record<string, unknown> | null) {
	const name = typeof payload?.factor_name === "string" && payload.factor_name.trim() ? payload.factor_name.trim().slice(0, 80) : null;
	const subject = "An authenticator app was added to your Phaseo account";
	const lead = name
		? `An authenticator app ("${name}") was just added to your Phaseo account for two-factor sign-in.`
		: "An authenticator app was just added to your Phaseo account for two-factor sign-in.";
	const fine = "If this was you, there's nothing to do. For its first day it can't be used to confirm sensitive changes; codes come by email until then.";
	const notYou = "If this wasn't you, someone may be signed in to your account. Remove the authenticator, change your password and sign out of other sessions in Settings > Account.";
	const link = "https://phaseo.app/settings/account/mfa";

	return {
		subject,
		html: [
			"<div style=\"font-family: ui-sans-serif, system-ui; line-height: 1.5;\">",
			`<h2 style="margin: 0 0 12px;">${escapeHtml(subject)}</h2>`,
			`<p style="margin: 0 0 12px;">${escapeHtml(lead)}</p>`,
			`<p style="margin: 0 0 12px;">${escapeHtml(fine)}</p>`,
			`<p style="margin: 0 0 12px;"><strong>${escapeHtml(notYou)}</strong></p>`,
			`<p style="margin: 0;"><a href="${link}">Review two-factor sign-in</a></p>`,
			"</div>",
		].join(""),
		text: [subject, "", lead, "", fine, "", notYou, "", `Review two-factor sign-in: ${link}`].join("\n"),
	};
}
