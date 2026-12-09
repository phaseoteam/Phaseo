// The "Confirm it's you" email: a 6-digit code, sent straight through Resend (the email outbox
// runs once a minute, too slow for someone waiting on a code).

const SENDER = "Phaseo <noreply@phaseo.app>";

function escapeHtml(value: string): string {
	return value.replace(/[&<>"']/g, (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[char]!);
}

function formatUsd(cents: number): string {
	return new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" }).format(cents / 100);
}

const ACTION_WORDS: Record<string, string> = {
	api_keys: "a change to your API keys",
	provider_keys: "a change to your provider keys",
	payment_methods: "a change to your payment methods",
	deletions: "a deletion in your workspace",
	members: "a change to your workspace's members",
	settings: "a change to your security settings",
};

export function stepUpEmailContent(args: { code: string; amountCents: number | null; action?: string | null }) {
	const action = args.amountCents
		? `a ${formatUsd(args.amountCents)} credit purchase`
		: (args.action && ACTION_WORDS[args.action]) || "a change to your account";
	const subject = `${args.code} is your Phaseo confirmation code`;
	const text = [
		`Your code: ${args.code}`,
		"",
		`Enter it on Phaseo to confirm ${action}. The code expires in 10 minutes.`,
		"",
		"If this wasn't you, don't share the code. Change your password and turn on two-factor sign-in in Settings > Account > Security.",
	].join("\n");
	const html = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="light">
<title>${escapeHtml(subject)}</title>
</head>
<body style="margin:0;padding:0;background:#f4f4f5;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;color:#18181b;">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#f4f4f5;">
<tr><td align="center" style="padding:32px 16px;">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:480px;background:#ffffff;border:1px solid #e4e4e7;border-radius:8px;color:#18181b;">
<tr><td style="padding:32px 32px 8px 32px;"><img src="https://phaseo.app/email/phaseo-wordmark.png" width="134" height="28" alt="Phaseo" style="display:block;border:0;outline:none;text-decoration:none;height:28px;width:134px;"></td></tr>
<tr><td style="padding:16px 32px 0 32px;font-size:18px;font-weight:600;color:#18181b;">Confirm it's you</td></tr>
<tr><td style="padding:8px 32px 0 32px;font-size:15px;line-height:1.55;color:#3f3f46;">Enter this code on Phaseo to confirm ${escapeHtml(action)}.</td></tr>
<tr><td align="center" style="padding:24px 32px;">
<div style="-webkit-user-select:all;user-select:all;display:inline-block;padding:14px 22px;border:1px solid #e4e4e7;border-radius:6px;background:#fafafa;font-family:'SFMono-Regular',Menlo,Consolas,monospace;font-size:32px;font-weight:600;letter-spacing:0.3em;color:#18181b;">${escapeHtml(args.code)}</div>
</td></tr>
<tr><td style="padding:0 32px 24px 32px;font-size:13px;line-height:1.55;color:#71717a;">The code expires in 10 minutes.</td></tr>
<tr><td style="padding:0 32px;"><div style="border-top:1px solid #e4e4e7;height:0;line-height:0;font-size:0;">&nbsp;</div></td></tr>
<tr><td style="padding:20px 32px 32px 32px;font-size:13px;line-height:1.55;color:#71717a;">If this wasn't you, don't share the code: someone may have your password. Change it, and turn on two-factor sign-in in Settings &gt; Account &gt; Security.</td></tr>
</table>
</td></tr>
</table>
</body>
</html>`;
	return { subject, text, html };
}

export async function sendStepUpEmail(args: { to: string; code: string; amountCents: number | null; action?: string | null; idempotencyKey: string }): Promise<boolean> {
	const apiKey = String(process.env.RESEND_API_KEY ?? "").trim();
	if (!apiKey) {
		console.error("[step-up] RESEND_API_KEY is not configured");
		return false;
	}
	const { subject, text, html } = stepUpEmailContent(args);
	try {
		const response = await fetch("https://api.resend.com/emails", {
			method: "POST",
			headers: {
				Authorization: `Bearer ${apiKey}`,
				"Content-Type": "application/json",
				"Idempotency-Key": args.idempotencyKey,
			},
			body: JSON.stringify({ from: SENDER, to: [args.to], subject, text, html }),
		});
		if (!response.ok) {
			console.error("[step-up] Resend refused the email", { status: response.status });
			return false;
		}
		return true;
	} catch (error) {
		console.error("[step-up] sending the email failed", { error: error instanceof Error ? error.message : String(error) });
		return false;
	}
}
