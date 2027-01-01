// Email to a person when a browser their account has never used signs in (queued by
// public.session_device_seen from phaseo.app). It names the browser and approximate place, and
// points to the Sessions page to sign it out.

function escapeHtml(value: string): string {
	return value
		.replaceAll("&", "&amp;")
		.replaceAll("<", "&lt;")
		.replaceAll(">", "&gt;")
		.replaceAll("\"", "&quot;")
		.replaceAll("'", "&#39;");
}

function text(value: unknown, max: number): string | null {
	return typeof value === "string" && value.trim() ? value.trim().slice(0, max) : null;
}

function countryName(code: string | null): string | null {
	if (!code) return null;
	try {
		return new Intl.DisplayNames(["en"], { type: "region" }).of(code) ?? code;
	} catch {
		return code;
	}
}

export function renderNewSignInEmail(payload: Record<string, unknown> | null) {
	const [browser, os] = String(text(payload?.device, 64) ?? "").split("/");
	const known = (part: string | undefined) => (part && part !== "Other" ? part : null);
	const device = known(browser) && known(os) ? `${known(browser)} on ${known(os)}` : known(browser) ?? known(os) ?? "a new browser";
	const country = countryName(text(payload?.country, 2));
	const city = text(payload?.city, 80);
	const place = city && country ? `${city}, ${country}` : country;
	const signedInAt = text(payload?.signed_in_at, 40);
	const when = signedInAt && Number.isFinite(Date.parse(signedInAt))
		? new Intl.DateTimeFormat("en-GB", { dateStyle: "medium", timeStyle: "short", timeZone: "UTC" }).format(new Date(signedInAt)) + " UTC"
		: null;

	const subject = "New sign-in to your Phaseo account";
	const lead = `There was a new sign-in to your Phaseo account from ${device}${place ? ` near ${place}` : ""}. You haven't used this browser before.`;
	const fine = "If this was you, there's nothing to do.";
	const notYou = "If this wasn't you, sign that device out under Settings > Account > Sessions, then change your password and turn on two-factor sign-in.";
	const link = "https://phaseo.app/settings/account/sessions";
	const details = [`Browser: ${device}`, place ? `Location (approximate): ${place}` : null, when ? `Time: ${when}` : null].filter((line): line is string => line !== null);

	return {
		subject,
		html: [
			"<div style=\"font-family: ui-sans-serif, system-ui; line-height: 1.5;\">",
			`<h2 style="margin: 0 0 12px;">${escapeHtml(subject)}</h2>`,
			`<p style="margin: 0 0 12px;">${escapeHtml(lead)}</p>`,
			`<p style="margin: 0 0 12px;">${details.map(escapeHtml).join("<br>")}</p>`,
			`<p style="margin: 0 0 12px;">${escapeHtml(fine)}</p>`,
			`<p style="margin: 0 0 12px;"><strong>${escapeHtml(notYou)}</strong></p>`,
			`<p style="margin: 0;"><a href="${link}">Review your signed-in devices</a></p>`,
			"</div>",
		].join(""),
		text: [subject, "", lead, "", ...details, "", fine, "", notYou, "", `Review your signed-in devices: ${link}`].join("\n"),
	};
}
