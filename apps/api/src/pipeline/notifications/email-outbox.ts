import { getSupabaseAdmin } from "@/runtime/env";
import { isResendContactUnsubscribed, sendEmail } from "@/lib/email/resend";
import { getBindings } from "@/runtime/env";
import { getEmailSuppressionReason } from "@/pipeline/notifications/email-suppressions";
import { getModelDeprecationTemplateVariables, renderModelDeprecationEmail } from "@/pipeline/notifications/model-deprecation";
import { renderModelSubstitutionEmail } from "@/pipeline/notifications/model-substitution";
import { renderSlackAgentRefusedEmail } from "@/pipeline/notifications/slack-agent-refused";
import { renderFeedbackRequestEmail } from "@/pipeline/notifications/feedback-request";
import { renderStorageIncidentEmail } from "@/pipeline/notifications/storage-incident";
import { renderCreditTopupConfirmationEmail } from "@/pipeline/notifications/credit-topup-confirmation";
import { renderAuthenticatorAddedEmail } from "@/pipeline/notifications/authenticator-added";
import { renderNewSignInEmail } from "@/pipeline/notifications/new-sign-in";
import { renderSpendReportEmail } from "@/pipeline/notifications/spend-report-email";

type OutboxRow = {
	id: string;
	created_at: string;
	dedupe_key: string | null;
	kind: string;
	template: string;
	to_email: string;
	subject: string | null;
	workspace_id: string | null;
	user_id: string | null;
	payload: Record<string, unknown> | null;
	attempts: number;
	last_error: string | null;
	sent_at: string | null;
};

function escapeHtml(value: string): string {
	return value
		.replaceAll("&", "&amp;")
		.replaceAll("<", "&lt;")
		.replaceAll(">", "&gt;")
		.replaceAll("\"", "&quot;")
		.replaceAll("'", "&#39;");
}

function renderLowBalanceEmail(payload: Record<string, unknown> | null): {
	subject: string;
	html: string;
	text: string;
} {
	const teamName = typeof payload?.team_name === "string" ? payload.team_name : "your team";
	const balanceUsd =
		typeof payload?.balance_usd === "number" ? payload.balance_usd : null;
	const thresholdUsd =
		typeof payload?.threshold_usd === "number" ? payload.threshold_usd : null;

	const subject = "Low balance alert";
	const bodyLine =
		balanceUsd != null && thresholdUsd != null
			? `Your Phaseo balance for ${teamName} is $${balanceUsd.toFixed(2)} (threshold: $${thresholdUsd.toFixed(2)}).`
			: `Your Phaseo balance for ${teamName} is below your configured threshold.`;

	return {
		subject,
		html: [
			"<div style=\"font-family: ui-sans-serif, system-ui; line-height: 1.5;\">",
			"<h2 style=\"margin: 0 0 12px;\">Low balance alert</h2>",
			`<p style=\"margin: 0 0 12px;\">${bodyLine}</p>`,
			"<p style=\"margin: 0;\">Top up credits in Settings → Credits.</p>",
			"</div>",
		].join(""),
		text: `Low balance alert\n\n${bodyLine}\n\nTop up credits in Settings -> Credits.`,
	};
}

function renderSecurityLeakedKeyEmail(payload: Record<string, unknown> | null): {
	subject: string;
	html: string;
	text: string;
} {
	const workspaceName =
		typeof payload?.workspace_name === "string" && payload.workspace_name.trim()
			? payload.workspace_name.trim()
			: "your workspace";
	const keyPreview =
		typeof payload?.key_preview === "string" && payload.key_preview.trim()
			? payload.key_preview.trim()
			: "the reported key";
	const source =
		typeof payload?.reported_source === "string" && payload.reported_source.trim()
			? payload.reported_source.trim()
			: "an external source";
	const evidenceUrl =
		typeof payload?.evidence_url === "string" && payload.evidence_url.trim()
			? payload.evidence_url.trim()
			: null;
	const autoRevoked = payload?.auto_revoked === true;
	const subject = autoRevoked
		? "Security alert: exposed API key revoked"
		: "Security alert: exposed API key reported";
	const lead = autoRevoked
		? `A Phaseo API key for ${workspaceName} was reported as publicly exposed and has been revoked.`
		: `A Phaseo API key for ${workspaceName} was reported as publicly exposed.`;
	const actionLine = autoRevoked
		? "Create a replacement key and update any environments that were using the exposed key."
		: "Review the key immediately and rotate or revoke it if the exposure is legitimate.";
	const escapedSubject = escapeHtml(subject);
	const escapedLead = escapeHtml(lead);
	const escapedKeyPreview = escapeHtml(keyPreview);
	const escapedSource = escapeHtml(source);
	const escapedActionLine = escapeHtml(actionLine);
	const escapedEvidenceUrl = evidenceUrl ? escapeHtml(evidenceUrl) : null;

	return {
		subject,
		html: [
			"<div style=\"font-family: ui-sans-serif, system-ui; line-height: 1.5;\">",
			`<h2 style="margin: 0 0 12px;">${escapedSubject}</h2>`,
			`<p style="margin: 0 0 12px;">${escapedLead}</p>`,
			`<p style="margin: 0 0 12px;"><strong>Key:</strong> ${escapedKeyPreview}</p>`,
			`<p style="margin: 0 0 12px;"><strong>Reported source:</strong> ${escapedSource}</p>`,
			escapedEvidenceUrl
				? `<p style="margin: 0 0 12px;"><strong>Evidence:</strong> <a href="${escapedEvidenceUrl}">${escapedEvidenceUrl}</a></p>`
				: "",
			`<p style="margin: 0;">${escapedActionLine}</p>`,
			"</div>",
		].join(""),
		text: [
			subject,
			"",
			lead,
			`Key: ${keyPreview}`,
			`Reported source: ${source}`,
			evidenceUrl ? `Evidence: ${evidenceUrl}` : null,
			"",
			actionLine,
		]
			.filter(Boolean)
			.join("\n"),
	};
}

function renderBillingAlertEmail(payload: Record<string, unknown> | null, kind: "auto_top_up_failed" | "payment_method_expiring") {
	const workspaceName = typeof payload?.workspace_name === "string" && payload.workspace_name.trim() ? payload.workspace_name.trim() : "your workspace";
	const settingsUrl = "https://phaseo.app/settings/credits";
	if (kind === "auto_top_up_failed") {
		const reason = typeof payload?.reason === "string" && payload.reason.trim() ? payload.reason.trim() : "The saved payment method could not be charged.";
		const subject = "Auto Top-Up failed";
		return {
			subject,
			html: `<div style="font-family: ui-sans-serif, system-ui; line-height: 1.5;"><h2 style="margin:0 0 12px;">${subject}</h2><p style="margin:0 0 12px;">Phaseo could not automatically add credits to ${escapeHtml(workspaceName)}.</p><p style="margin:0 0 12px;">${escapeHtml(reason)}</p><p style="margin:0;"><a href="${settingsUrl}">Review credits and payment methods</a>.</p></div>`,
			text: `${subject}\n\nPhaseo could not automatically add credits to ${workspaceName}.\n${reason}\n\nReview credits and payment methods: ${settingsUrl}`,
		};
	}
	const rawBrand = typeof payload?.brand === "string" && payload.brand.trim() ? payload.brand.trim() : "card";
	const brand = `${rawBrand.charAt(0).toUpperCase()}${rawBrand.slice(1)}`;
	const last4 = typeof payload?.last4 === "string" && payload.last4.trim() ? payload.last4.trim() : "unknown";
	const expiry = typeof payload?.expiry === "string" && payload.expiry.trim() ? payload.expiry.trim() : "soon";
	const subject = "Payment method expiring soon";
	return {
		subject,
		html: `<div style="font-family: ui-sans-serif, system-ui; line-height: 1.5;"><h2 style="margin:0 0 12px;">${subject}</h2><p style="margin:0 0 12px;">The ${escapeHtml(brand)} ending in ${escapeHtml(last4)} for ${escapeHtml(workspaceName)} expires ${escapeHtml(expiry)}.</p><p style="margin:0;"><a href="${settingsUrl}">Update your payment method</a> to avoid interrupted Auto Top-Ups.</p></div>`,
		text: `${subject}\n\nThe ${brand} ending in ${last4} for ${workspaceName} expires ${expiry}.\n\nUpdate your payment method to avoid interrupted Auto Top-Ups: ${settingsUrl}`,
	};
}

function renderIoRetentionEmail(
	payload: Record<string, unknown> | null,
	kind: "grace" | "suspended",
): {
	subject: string;
	html: string;
	text: string;
} {
	const workspaceName =
		typeof payload?.workspace_name === "string" && payload.workspace_name.trim()
			? payload.workspace_name.trim()
			: "your workspace";
	const amountUsd =
		typeof payload?.amount_usd === "number" && Number.isFinite(payload.amount_usd)
			? payload.amount_usd
			: null;
	const eventUnits =
		typeof payload?.event_units === "number" && Number.isFinite(payload.event_units)
			? payload.event_units
			: typeof payload?.event_units === "string"
				? Number(payload.event_units)
				: null;
	const retentionDays =
		typeof payload?.retention_days === "number" && Number.isFinite(payload.retention_days)
			? payload.retention_days
			: 90;
	const graceUntil =
		typeof payload?.grace_until === "string" && payload.grace_until.trim()
			? payload.grace_until.trim()
			: null;
	const subject =
		kind === "grace"
			? "I/O log retention billing paused"
			: "I/O log extended retention suspended";
	const escapedSubject = escapeHtml(subject);
	const escapedWorkspace = escapeHtml(workspaceName);
	const amountLine = amountUsd != null
		? `The estimated daily charge is $${amountUsd.toFixed(4)}.`
		: "The daily extended-retention charge could not be collected.";
	const unitsLine =
		eventUnits != null && Number.isFinite(eventUnits)
			? `${Math.trunc(eventUnits).toLocaleString()} retained log units are currently billable.`
			: "Extended-retention log units are currently billable.";
	const graceLine = graceUntil
		? `Grace period ends on ${new Date(graceUntil).toUTCString()}.`
		: "Top up credits to resume extended retention.";
	const lead =
		kind === "grace"
			? `Phaseo could not collect credits for ${retentionDays}-day I/O log retention on ${workspaceName}.`
			: `Extended I/O log retention for ${workspaceName} is suspended. Logs older than the included 90-day window may be deleted.`;
	const action =
		kind === "grace"
			? "Add credits before the grace period ends to keep extended I/O log retention active."
			: "Add credits and re-enable extended retention to keep future logs beyond the included 90-day window.";

	return {
		subject,
		html: [
			"<div style=\"font-family: ui-sans-serif, system-ui; line-height: 1.5;\">",
			`<h2 style="margin: 0 0 12px;">${escapedSubject}</h2>`,
			`<p style="margin: 0 0 12px;">${escapeHtml(lead)}</p>`,
			`<p style="margin: 0 0 12px;">${escapeHtml(amountLine)} ${escapeHtml(unitsLine)}</p>`,
			`<p style="margin: 0 0 12px;">${escapeHtml(graceLine)}</p>`,
			`<p style="margin: 0;">${escapeHtml(action)}</p>`,
			`<p style="margin: 12px 0 0; color: #64748b;">Workspace: ${escapedWorkspace}</p>`,
			"</div>",
		].join(""),
		text: [
			subject,
			"",
			lead,
			`${amountLine} ${unitsLine}`,
			graceLine,
			"",
			action,
			`Workspace: ${workspaceName}`,
		].join("\n"),
	};
}

function renderEmailForRow(row: OutboxRow): {
	subject: string;
	templateId?: string;
	variables?: Record<string, string | number>;
	html?: string;
	text?: string;
	from?: string;
	replyTo?: string;
	headers?: Record<string, string>;
} {
	const bindings = getBindings();
	if (row.template === "feedback_request" || row.kind === "feedback_request") {
		return renderFeedbackRequestEmail(row.payload ?? {});
	}
	// Per-recipient spend reports. The routed spend_report row (same template) never reaches here.
	if (row.kind === "spend_report_email") {
		const rendered = renderSpendReportEmail(row.payload ?? {});
		return { subject: row.subject ?? rendered.subject, html: rendered.html, text: rendered.text, headers: rendered.headers };
	}
	if (row.template === "low_balance" || row.kind === "low_balance") {
		const templateId = bindings.RESEND_TEMPLATE_LOW_BALANCE_ID?.trim() || "";
		if (!templateId) throw new Error("missing_resend_template_low_balance_id");

		const payload = row.payload ?? {};
		const balanceUsd = typeof payload.balance_usd === "number" ? payload.balance_usd : null;
		const thresholdUsd =
			typeof payload.threshold_usd === "number" ? payload.threshold_usd : null;
		const teamName =
			typeof payload.team_name === "string" && payload.team_name.trim()
				? payload.team_name.trim()
				: "your workspace";

		return {
			subject: row.subject ?? "Low balance alert",
			templateId,
			variables: {
				USER_FIRST_NAME:
					(typeof payload.user_first_name === "string" && payload.user_first_name.trim()) ||
					"there",
				BALANCE_REMAINING: balanceUsd ?? "",
				LOW_BALANCE_THRESHOLD: thresholdUsd ?? "",
				WORKSPACE_NAME: teamName,
			},
		};
	}
	if (row.template === "security_leaked_key" || row.kind === "security_leaked_key") {
		const rendered = renderSecurityLeakedKeyEmail(row.payload ?? {});
		return {
			subject: row.subject ?? rendered.subject,
			html: rendered.html,
			text: rendered.text,
		};
	}
	if (row.template === "security_new_sign_in" || row.kind === "security_new_sign_in") {
		const rendered = renderNewSignInEmail(row.payload ?? {});
		return { subject: row.subject ?? rendered.subject, html: rendered.html, text: rendered.text };
	}
	if (row.template === "security_authenticator_added" || row.kind === "security_authenticator_added") {
		const rendered = renderAuthenticatorAddedEmail(row.payload ?? {});
		return { subject: row.subject ?? rendered.subject, html: rendered.html, text: rendered.text };
	}
	if (row.template === "security_storage_incident" || row.kind === "security_storage_incident") {
		const rendered = renderStorageIncidentEmail(row.payload ?? {});
		return { subject: row.subject ?? rendered.subject, html: rendered.html, text: rendered.text };
	}
	if (row.template === "auto_top_up_failed" || row.kind === "auto_top_up_failed") {
		const rendered = renderBillingAlertEmail(row.payload ?? {}, "auto_top_up_failed");
		return { subject: row.subject ?? rendered.subject, html: rendered.html, text: rendered.text };
	}
	if (row.template === "payment_method_expiring" || row.kind === "payment_method_expiring") {
		const rendered = renderBillingAlertEmail(row.payload ?? {}, "payment_method_expiring");
		return { subject: row.subject ?? rendered.subject, html: rendered.html, text: rendered.text };
	}
	if (row.template === "model_deprecation" || row.kind === "model_deprecation") {
		const rendered = renderModelDeprecationEmail(row.payload ?? {});
		const templateId = bindings.RESEND_TEMPLATE_MODEL_DEPRECATION_ID?.trim() || "";
		if (templateId) {
			return {
				subject: row.subject ?? rendered.subject,
				templateId,
				variables: getModelDeprecationTemplateVariables(row.payload ?? {}),
			};
		}
		return { subject: row.subject ?? rendered.subject, html: rendered.html, text: rendered.text };
	}
	if (row.template === "model_substitution" || row.kind === "model_substitution") {
		const rendered = renderModelSubstitutionEmail(row.payload ?? {});
		return { subject: row.subject ?? rendered.subject, html: rendered.html, text: rendered.text };
	}
	if (row.template === "io_retention_grace" || row.kind === "io_retention_grace") {
		const rendered = renderIoRetentionEmail(row.payload ?? {}, "grace");
		return {
			subject: row.subject ?? rendered.subject,
			html: rendered.html,
			text: rendered.text,
		};
	}
	if (row.template === "io_retention_suspended" || row.kind === "io_retention_suspended") {
		const rendered = renderIoRetentionEmail(row.payload ?? {}, "suspended");
		return {
			subject: row.subject ?? rendered.subject,
			html: rendered.html,
			text: rendered.text,
		};
	}
	if (row.template === "slack_agent_refused" || row.kind === "slack_agent_refused") {
		const rendered = renderSlackAgentRefusedEmail(row.payload ?? {});
		return { subject: row.subject ?? rendered.subject, html: rendered.html, text: rendered.text };
	}
	if (row.template === "credit_topup_confirmation" || row.kind === "credit_topup_confirmation") {
		const rendered = renderCreditTopupConfirmationEmail(row.payload ?? {});
		return { subject: row.subject ?? rendered.subject, html: rendered.html, text: rendered.text };
	}
	throw new Error(`unsupported_email_template:${row.template || row.kind}`);
}

const FEEDBACK_REQUESTS_PER_DRAIN = 5;

export async function drainEmailOutbox(limit = 25): Promise<{
	processed: number;
	sent: number;
	failed: number;
}> {
	const supabase = getSupabaseAdmin();
	const bindings = getBindings();
	const columns =
		"id,created_at,dedupe_key,kind,template,to_email,subject,workspace_id,user_id,payload,attempts,last_error,sent_at";

	// Routed notifications have their own destination snapshot and delivery job.
	// Keep them out of the legacy owner-email drain so a routed model_deprecation
	// event is not also emailed here. Spend rule events (spend_alert, spend_blocked,
	// spend_report) are routed-only too. The owner and admin copies of a deprecation
	// notice are separate model_deprecation_email rows, which this drain sends, and so are
	// the owner and admin copies of a spend report (spend_report_email).
	// Feedback requests are drained separately below so a daily batch never delays
	// transactional email.
	const { data, error } = await supabase
		.from("email_outbox")
		.select(columns)
		.is("sent_at", null)
		.lt("attempts", 5)
		.not("kind", "in", '("notification_test","model_deprecation","feedback_request","rate_limit_throttled","broadcast_destination_failing","spend_alert","spend_blocked","spend_report")')
		.order("created_at", { ascending: true })
		.limit(limit);

	if (error) {
		throw new Error(`email_outbox_fetch_error:${error.message ?? "unknown"}`);
	}

	const rows = (data ?? []) as unknown as OutboxRow[];

	// Feedback requests only use capacity transactional email left over, a few per
	// run, which also spreads a day's batch out instead of sending it in one burst.
	const feedbackLimit = Math.min(FEEDBACK_REQUESTS_PER_DRAIN, limit - rows.length);
	if (feedbackLimit > 0) {
		const { data: feedbackData, error: feedbackError } = await supabase
			.from("email_outbox")
			.select(columns)
			.is("sent_at", null)
			.lt("attempts", 5)
			.eq("kind", "feedback_request")
			.order("created_at", { ascending: true })
			.limit(feedbackLimit);
		if (feedbackError) {
			throw new Error(`email_outbox_fetch_error:${feedbackError.message ?? "unknown"}`);
		}
		rows.push(...((feedbackData ?? []) as unknown as OutboxRow[]));
	}
	let sent = 0;
	let failed = 0;

	for (const row of rows) {
		try {
			const suppressionReason = await getEmailSuppressionReason(row.to_email);
			if (suppressionReason) {
				const { error: suppressionUpdateError } = await supabase
					.from("email_outbox")
					.update({
						attempts: 5,
						last_error: `suppressed:${suppressionReason}`,
					})
					.eq("id", row.id);
				if (suppressionUpdateError) {
					throw new Error(`email_outbox_update_error:${suppressionUpdateError.message ?? "unknown"}`);
				}
				failed += 1;
				continue;
			}

			// Feedback requests are non-essential. They are dropped once the account is
			// deleted (deletion clears the row's user_id and removes the feedback request
			// its link points to), and they honour Resend's own unsubscribe state.
			// Transactional mail (billing, alerts) does neither.
			const isFeedbackRequest = row.template === "feedback_request" || row.kind === "feedback_request";
			// A spend report for a deleted account (user_id cleared) is dropped too. Unsubscribing
			// cancels unsent reports in the database (set_spend_report_subscription).
			const feedbackSkipReason = row.kind === "spend_report_email" && !row.user_id
				? "user_deleted"
				: !isFeedbackRequest
				? null
				: !row.user_id
					? "user_deleted"
					: (await isResendContactUnsubscribed(row.to_email))
						? "unsubscribed:resend"
						: null;
			if (feedbackSkipReason) {
				const { error: skippedUpdateError } = await supabase
					.from("email_outbox")
					.update({
						attempts: 5,
						last_error: feedbackSkipReason,
					})
					.eq("id", row.id);
				if (skippedUpdateError) {
					throw new Error(`email_outbox_update_error:${skippedUpdateError.message ?? "unknown"}`);
				}
				failed += 1;
				continue;
			}

			// Best-effort enrichment for template variables.
			// Keep this at send-time so event producers can stay minimal.
			if (
				(row.template === "low_balance" ||
					row.kind === "low_balance") &&
				bindings.RESEND_TEMPLATE_LOW_BALANCE_ID?.trim()
			) {
				if (!row.payload) row.payload = {};
				if (!row.payload.user_first_name && row.user_id) {
					try {
						const userRes = await (supabase as any).auth.admin.getUserById(row.user_id);
						const meta = userRes?.data?.user?.user_metadata ?? {};
						const first =
							(typeof meta?.first_name === "string" && meta.first_name.trim()) ||
							(typeof meta?.given_name === "string" && meta.given_name.trim()) ||
							(typeof meta?.full_name === "string" && meta.full_name.trim().split(/\s+/)[0]) ||
							(typeof meta?.name === "string" && meta.name.trim().split(/\s+/)[0]) ||
							"";
						if (first) {
							(row.payload as any).user_first_name = first;
						}
					} catch {
						// ignore enrichment failures
					}
				}
			}

			const rendered = renderEmailForRow(row);
			if (rendered.templateId) {
				await sendEmail({
					to: row.to_email,
					subject: rendered.subject,
					template: { id: rendered.templateId, variables: rendered.variables },
					...(row.dedupe_key ? { idempotencyKey: row.dedupe_key } : {}),
				});
			} else {
				await sendEmail({
					to: row.to_email,
					subject: rendered.subject,
					html: rendered.html,
					text: rendered.text,
					...(rendered.from ? { from: rendered.from } : {}),
					...(rendered.replyTo ? { replyTo: rendered.replyTo } : {}),
					...(rendered.headers ? { headers: rendered.headers } : {}),
					...(row.dedupe_key ? { idempotencyKey: row.dedupe_key } : {}),
				});
			}

			const { error: updateErr } = await supabase
				.from("email_outbox")
				.update({
					sent_at: new Date().toISOString(),
					last_error: null,
				})
				.eq("id", row.id);

			if (updateErr) {
				throw new Error(`email_outbox_update_error:${updateErr.message ?? "unknown"}`);
			}

			sent += 1;
		} catch (err) {
			failed += 1;
			const message = err instanceof Error ? err.message : String(err);
			await supabase
				.from("email_outbox")
				.update({
					attempts: (row.attempts ?? 0) + 1,
					last_error: message.slice(0, 2000),
				})
				.eq("id", row.id);
		}
	}

	return { processed: rows.length, sent, failed };
}
