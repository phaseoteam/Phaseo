import { createFileRoute } from "@tanstack/react-router";
import { createStripeCheckoutResponse } from "@/lib/server/createStripeCheckoutResponse";
import { rejectCrossOriginRequest } from "@/lib/http/sameOrigin";

// Legacy compatibility route. The active UI uses /api/checkout/create.

async function handlePost(req: Request) {
	const crossOrigin = rejectCrossOriginRequest(req); if (crossOrigin) return crossOrigin;
	try {
		const body = await req.json();
		const purchaseAmount = Number(body?.purchase_amount_cents);
		const totalAmount = Number(body?.total_amount_cents) || purchaseAmount;
		const requestedWorkspaceId =
			typeof body?.workspace_id === "string" && body.workspace_id.trim().length > 0
				? body.workspace_id.trim()
				: undefined;

		if (!purchaseAmount || Number.isNaN(purchaseAmount) || purchaseAmount < 500) {
			return Response.json(
				{ error: "Invalid purchase amount. Minimum $5 (500 cents)." },
				{ status: 400 },
			);
		}

		return await createStripeCheckoutResponse({
			amountPence: totalAmount,
			countryCode: body?.country_code,
			kind: "oneoff",
			notificationCheckoutKind: "legacy_checkout",
			originHeader: req.headers.get("origin"),
			refererHeader: req.headers.get("referer"),
			acceptLanguage: req.headers.get("accept-language"),
			requestedWorkspaceId,
			request: req,
			riskSignals: body?.risk_signals,
			riskAssessmentId: body?.risk_assessment_id,
		});
	} catch (err: any) {
		if (err?.message === "unauthorized") {
			return Response.json({ error: "Unauthorized" }, { status: 401 });
		}
		if (err?.message === "missing_workspace") {
			return Response.json({ error: "Missing workspace" }, { status: 400 });
		}
		return Response.json({ error: err?.message || "unknown" }, { status: 500 });
	}
}

export const Route = createFileRoute("/api/checkout/")({
	server: {
		handlers: {
			POST: ({ request }) => handlePost(request),
		},
	},
});
