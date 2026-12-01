// Compact summaries of tiered token prices for the provider table and inspector.

import { GroupedInputPrice } from "./GroupedInputPrice";
import { CacheWritePricing, groupCacheWriteTiers } from "./CacheWritePricing";
import React from "react";
import { cn } from "@/lib/utils";
import { formatUsdExact } from "@phaseo/app-kit/format";
import {
	compareTokenTiers,
	type ProviderTablePriceSummary,
	type TokenTier,
} from "@/components/(data)/model/pricing/pricingHelpers";

function hasTokenTierComparison(tier: TokenTier): boolean {
	return (
		tier.basePer1M != null &&
		Number.isFinite(tier.basePer1M) &&
		Math.abs(tier.basePer1M - tier.per1M) > 1e-9
	);
}

function getTokenTierConditions(tiers: TokenTier[]): Array<string | null> {
	const conditions = tiers.map((tier) =>
		tier.label && tier.label !== "All usage" ? tier.label : null,
	);
	if (conditions[0]) return conditions;
	const firstExplicitCondition = conditions.find(Boolean) ?? null;
	if (!firstExplicitCondition) return conditions;
	const match = firstExplicitCondition.match(/^(>=|<=|>|<|≥|≤)\s*(.+)$/u);
	if (!match) return conditions;
	const [, operator, threshold] = match;
	const complement =
		operator === ">"
			? "≤"
			: operator === ">=" || operator === "≥"
				? "<"
				: operator === "<"
					? "≥"
					: ">";
	conditions[0] = `${complement} ${threshold}`;
	return conditions;
}

export function renderCompactTierSummary(
	tiers: TokenTier[] | null | undefined,
	valueClassName: string | undefined,
	freeLabel: string,
	l: (value: string | null | undefined) => string,
) {
	const orderedTiers = [...(tiers ?? [])].sort(compareTokenTiers);
	if (!orderedTiers.length) {
		return (
			<div className="mt-0.5 text-lg font-semibold tabular-nums text-foreground">
				--
			</div>
		);
	}
	const hasAnyComparison = orderedTiers.some(hasTokenTierComparison);
	const conditions = getTokenTierConditions(orderedTiers);

	return (
		<div
			className={cn(
				"mt-0.5 inline-grid items-baseline gap-x-1.5 gap-y-1",
				hasAnyComparison
					? "grid-cols-[repeat(3,max-content)]"
					: "grid-cols-[repeat(2,max-content)]",
			)}
		>
			{orderedTiers.map((tier, index) => {
				const hasComparison = hasTokenTierComparison(tier);
				return (
					<React.Fragment key={`${tier.label}-${tier.per1M}-${index}`}>
						{hasAnyComparison ? (
							<span
								className={cn(
									"text-left text-xs tabular-nums",
									hasComparison
										? "text-muted-foreground line-through"
										: "text-transparent",
								)}
							>
								{hasComparison ? formatUsdExact(tier.basePer1M!) ?? "—" : null}
							</span>
						) : null}
						<span
							className={cn(
								"text-left text-xs font-semibold tabular-nums text-foreground",
								valueClassName,
							)}
						>
							{tier.per1M === 0 ? freeLabel : formatUsdExact(tier.per1M) ?? "—"}
						</span>
						<span className="whitespace-nowrap text-left text-[10px] text-muted-foreground">
							{l(conditions[index])}
						</span>
					</React.Fragment>
				);
			})}
		</div>
	);
}

export function renderSecondaryTierSummary(
	label: string,
	tiers: TokenTier[] | null | undefined,
	unitLabel: string | undefined,
	valueClassName: string | undefined,
	freeLabel: string,
	l: (value: string | null | undefined) => string,
	locale: string,
) {
	const orderedTiers = [...(tiers ?? [])].sort(compareTokenTiers);
	if (!orderedTiers.length) {
		return <div className="text-xs font-semibold tabular-nums text-foreground">--</div>;
	}
	const cacheWriteGroups = groupCacheWriteTiers(orderedTiers);
	if (cacheWriteGroups) {
		return <CacheWritePricing label={label} groups={cacheWriteGroups} unitLabel={unitLabel} valueClassName={valueClassName} freeLabel={freeLabel} locale={locale} localizeLabel={l} />;
	}
	const hasAnyComparison = orderedTiers.some(hasTokenTierComparison);
	const conditions = getTokenTierConditions(orderedTiers);

	return (
		<div
			className={cn(
				"grid w-full min-w-0 items-baseline gap-x-1.5 gap-y-0.5",
				hasAnyComparison
					? "grid-cols-[repeat(3,max-content)_minmax(0,1fr)]"
					: "grid-cols-[repeat(2,max-content)_minmax(0,1fr)]",
			)}
		>
			{orderedTiers.map((tier, index) => {
				const hasComparison = hasTokenTierComparison(tier);
				return (
					<React.Fragment key={`${tier.label}-${tier.per1M}-${index}`}>
						<span className="whitespace-nowrap pr-3 text-[11px] text-muted-foreground">
							{index === 0 ? label : null}
						</span>
						{hasAnyComparison ? (
							<span
								className={cn(
									"text-left text-xs tabular-nums",
									hasComparison
										? "text-muted-foreground line-through"
										: "text-transparent",
								)}
							>
								{hasComparison ? formatUsdExact(tier.basePer1M!) ?? "—" : null}
							</span>
						) : null}
						<span
							className={cn(
								"text-left text-xs font-semibold tabular-nums text-foreground",
								valueClassName,
							)}
						>
							{tier.per1M === 0 ? freeLabel : formatUsdExact(tier.per1M) ?? "—"}
						</span>
						<span className="min-w-0 break-words text-left text-[10px] text-muted-foreground">
							{l(conditions[index])}
						</span>
					</React.Fragment>
				);
			})}
			<div
				className={cn(
					"justify-self-start text-[10px] text-muted-foreground",
					hasAnyComparison ? "col-span-3 col-start-2" : "col-span-2 col-start-2",
				)}
			>
				{l(unitLabel)}
			</div>
		</div>
	);
}

export function renderTablePriceSummary(
	summary: ProviderTablePriceSummary,
	accentClassName: string,
) {
	if (!summary.primary) {
		return <div className="font-medium tabular-nums text-foreground">--</div>;
	}

	const showVideoVariant = summary.primary.modality === "video";
	const variantLabels = [summary.primary.label, summary.secondary?.label]
		.filter((label): label is string => Boolean(label));
	return (
		<div className="text-right max-sm:text-left">
			<div className={cn("font-medium tabular-nums", accentClassName)}>
				{summary.primary.modality === "multimodal" ? <GroupedInputPrice price={summary.primary.formattedPrice} modalities={summary.primary.label} /> : summary.secondary
					? `${summary.primary.formattedPrice}–${summary.secondary.formattedPrice}`
					: summary.primary.formattedPrice}
			</div>
			{showVideoVariant ? (
				<div className="max-w-40 truncate text-[10px] font-normal text-muted-foreground max-sm:hidden">
					{variantLabels.join(" · ")}
					{summary.extraCount > 0 ? ` · +${summary.extraCount}` : ""}
				</div>
			) : null}
		</div>
	);
}
