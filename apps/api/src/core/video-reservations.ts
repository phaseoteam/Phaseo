// Purpose: Estimate and reserve video generation credits at job creation time.
// Why: Async video billing should hold funds when the job is accepted upstream.
// How: Computes quoted cost from pricing cards and records a wallet reservation.

import type { PriceCard } from "@pipeline/pricing/types";
import { applyByokServiceFee } from "@pipeline/pricing/byok-fee";
import { keyIdIsOAuthClientId } from "@core/request-key";
import { reserveWalletCredits } from "@core/wallet-reservations";
import { buildVideoPricingRequestOptions } from "@core/video-request-options";
import { computeVideoPricedUsage } from "@core/video-pricing";

export const VIDEO_RESERVATION_PREFIX = "video_hold:";

export type VideoReservationDenial = { status: number; code: string; reason: string };

function reservationDenial(reason: string): VideoReservationDenial | null {
	if (isInsufficientVideoReservationStatus(reason)) return { status: 402, code: "insufficient_funds", reason };
	if (/^(daily|weekly|monthly)_(cost|request)_limit_reached$/.test(reason) || reason === "key_limit_soft_blocked" ||
		/^department_(daily|weekly|monthly)_cost_budget_reached$/.test(reason)) {
		return { status: 429, code: "key_limit_exceeded", reason };
	}
	if (/^workspace_(daily|weekly|monthly|lifetime)_cost_budget_reached$/.test(reason)) {
		return { status: 429, code: "workspace_budget_exceeded", reason };
	}
	if (["key_not_found", "key_not_active", "key_wrong_workspace"].includes(reason)) {
		return { status: 401, code: "invalid_api_key", reason };
	}
	return null;
}

export type VideoReservationResult = {
	reservationId: string;
	held: boolean;
	amountNanos: number;
	status: string;
	pricedUsage?: Record<string, unknown>;
};

export function isInsufficientVideoReservationStatus(status: unknown): boolean {
	const normalized = typeof status === "string" ? status.trim().toLowerCase() : "";
	return normalized === "insufficient_funds" || normalized === "insufficient_balance";
}

function toPositiveNumber(value: unknown): number | null {
	const parsed = Number(value);
	if (!Number.isFinite(parsed) || parsed <= 0) return null;
	return parsed;
}

function toFiniteNumber(value: unknown): number | null {
	if (typeof value === "number" && Number.isFinite(value)) return value;
	if (typeof value === "string" && value.trim().length > 0) {
		const parsed = Number(value.trim());
		if (Number.isFinite(parsed)) return parsed;
	}
	return null;
}

function extractPricedTotalNanos(pricedUsage: Record<string, unknown>): number {
	const pricing =
		pricedUsage.pricing && typeof pricedUsage.pricing === "object" && !Array.isArray(pricedUsage.pricing)
			? (pricedUsage.pricing as Record<string, unknown>)
			: null;
	const pricingBreakdown =
		pricedUsage.pricing_breakdown && typeof pricedUsage.pricing_breakdown === "object" && !Array.isArray(pricedUsage.pricing_breakdown)
			? (pricedUsage.pricing_breakdown as Record<string, unknown>)
			: null;
	const nestedBreakdown =
		pricing?.pricing_breakdown && typeof pricing.pricing_breakdown === "object" && !Array.isArray(pricing.pricing_breakdown)
			? (pricing.pricing_breakdown as Record<string, unknown>)
			: null;
	return Math.max(
		0,
		Math.round(
			toFiniteNumber(nestedBreakdown?.total_nanos) ??
				toFiniteNumber(pricingBreakdown?.total_nanos) ??
				toFiniteNumber(pricing?.total_nanos) ??
				toFiniteNumber(pricedUsage.total_nanos) ??
				0,
		),
	);
}

function hasPricingLines(pricedUsage: Record<string, unknown>): boolean {
	const pricing =
		pricedUsage.pricing && typeof pricedUsage.pricing === "object" && !Array.isArray(pricedUsage.pricing)
			? (pricedUsage.pricing as Record<string, unknown>)
			: null;
	const pricingBreakdown =
		pricedUsage.pricing_breakdown && typeof pricedUsage.pricing_breakdown === "object" && !Array.isArray(pricedUsage.pricing_breakdown)
			? (pricedUsage.pricing_breakdown as Record<string, unknown>)
			: null;
	const nestedBreakdown =
		pricing?.pricing_breakdown && typeof pricing.pricing_breakdown === "object" && !Array.isArray(pricing.pricing_breakdown)
			? (pricing.pricing_breakdown as Record<string, unknown>)
			: null;
	return (
		(Array.isArray(pricing?.lines) && pricing.lines.length > 0) ||
		(Array.isArray(pricingBreakdown?.lines) && pricingBreakdown.lines.length > 0) ||
		(Array.isArray(nestedBreakdown?.lines) && nestedBreakdown.lines.length > 0)
	);
}

function hasPositiveVideoPricingRule(card: PriceCard): boolean {
	const videoMeters = new Set([
		"bfl_credits",
		"output_video_seconds",
		"output_video",
		"input_video_seconds",
		"input_video_count",
		"frame_rate",
		"total_tokens",
		"input_audio_seconds",
	]);
	return card.rules.some((rule) => {
		const meter = String((rule as any)?.meter ?? "").trim().toLowerCase();
		if (!videoMeters.has(meter)) return false;
		return (toFiniteNumber((rule as any)?.price_per_unit) ?? 0) > 0;
	});
}

export async function reserveVideoGenerationCredits(args: {
	workspaceId: string;
	keyId?: string | null;
	/** The request's key reference; an OAuth access token's (`oauth_…`) key ID is its client ID. */
	apiKeyRef?: string | null;
	onReservationDenied?: (denial: VideoReservationDenial) => void;
	videoId: string;
	providerId: string;
	model: string;
	seconds?: number | null;
	pricingCard?: PriceCard | null;
	requestOptions?: Record<string, unknown>;
	/** Estimated token meters for a model billed by tokens; see computeVideoPricedUsage. */
	providerUsageMeters?: Record<string, number> | null;
	isByok?: boolean;
}): Promise<VideoReservationResult> {
	const reservationId = `${VIDEO_RESERVATION_PREFIX}${args.videoId}`;
	const keyIsOAuthClient = keyIdIsOAuthClientId(args.apiKeyRef);
	const keyId = keyIsOAuthClient ? null : args.keyId;
	if (!keyId && !keyIsOAuthClient) throw new Error("video_reservation_key_required");
	const seconds = toPositiveNumber(args.seconds);
	if (!seconds || !args.pricingCard) {
		return {
			reservationId,
			held: false,
			amountNanos: 0,
			status: "skip_missing_seconds_or_pricing",
		};
	}

	const pricedBase = computeVideoPricedUsage({
		seconds,
		card: args.pricingCard,
		model: args.model,
		providerUsageMeters: args.providerUsageMeters,
		requestOptions: {
			...(args.requestOptions ?? {}),
			...buildVideoPricingRequestOptions({
				size: (args.requestOptions as any)?.size ?? (args.requestOptions as any)?.video_params?.size,
				resolution: (args.requestOptions as any)?.resolution ?? (args.requestOptions as any)?.video_params?.resolution,
				input_resolution:
					(args.requestOptions as any)?.input_resolution ?? (args.requestOptions as any)?.video_params?.input_resolution,
				seconds:
					(args.requestOptions as any)?.seconds ??
					(args.requestOptions as any)?.duration_seconds ??
					(args.requestOptions as any)?.video_params?.seconds ??
					(args.requestOptions as any)?.video_params?.duration_seconds ??
					seconds,
				quality: (args.requestOptions as any)?.quality ?? (args.requestOptions as any)?.video_params?.quality,
				video_params: (args.requestOptions as any)?.video_params,
			}),
		},
	});
	const baseTotalNanos = extractPricedTotalNanos(pricedBase as Record<string, unknown>);
	if (baseTotalNanos <= 0 && !hasPricingLines(pricedBase as Record<string, unknown>) && hasPositiveVideoPricingRule(args.pricingCard)) {
		return {
			reservationId,
			held: false,
			amountNanos: 0,
			status: "skip_missing_seconds_or_pricing",
			pricedUsage: pricedBase as Record<string, unknown>,
		};
	}
	const byokAdjusted = await applyByokServiceFee({
		workspaceId: args.workspaceId,
		isByok: Boolean(args.isByok),
		countRequest: false,
		baseCostNanos: baseTotalNanos,
		pricedUsage: pricedBase,
		currencyHint: "USD",
	});
	const totalNanos = Math.max(0, Number(byokAdjusted.totalNanos ?? 0) || 0);
	if (totalNanos <= 0) {
		return {
			reservationId,
			held: false,
			amountNanos: 0,
			status: "skip_zero_cost",
			pricedUsage: byokAdjusted.pricedUsage as Record<string, unknown>,
		};
	}

	const reserved = await reserveWalletCredits({
		workspaceId: args.workspaceId,
		reservationId,
		amountNanos: totalNanos,
		holdRefId: args.videoId,
		...(keyId ? { keyId, requestCount: 1 } : {}),
	});
	const denial = reservationDenial(reserved.status);
	if (denial) args.onReservationDenied?.(denial);

	return {
		reservationId,
		held: reserved.status === "held" && (reserved.applied || reserved.alreadyApplied),
		amountNanos: totalNanos,
		status: reserved.status,
		pricedUsage: byokAdjusted.pricedUsage as Record<string, unknown>,
	};
}
