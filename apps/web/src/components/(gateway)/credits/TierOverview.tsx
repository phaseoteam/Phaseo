import { DisplayMoneyMessage } from "./DisplayMoneyMessage";
import { Card, CardHeader, CardTitle, CardContent } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Progress } from "@/components/ui/progress";
import { TrendingUp, TrendingDown, ExternalLink, PiggyBank } from "lucide-react";
import { useSuspenseQuery } from "@tanstack/react-query";
import { creditsTierSummaryQuery } from "./creditsTierSummary.functions";
import { cn } from "@/lib/utils";
import Link from "@/components/link";
import { useTranslations } from "@/i18n/react";
import { DisplayNumber } from "@/components/display/DisplayValue";

const HIDE_ENTERPRISE_REFERENCES = true;

function money(amount: number, currency: string = "USD") {
	return (
		<DisplayNumber
			value={amount}
			options={{
				style: "currency",
				currency,
				minimumFractionDigits: 0,
				maximumFractionDigits: 0,
				notation: "standard",
			}}
		/>
	);
}

interface Props {
	workspaceId?: string;
}

export default function TierOverview({ workspaceId }: Props) {
	const t = useTranslations("SettingsUI.credits");
	let lastMonthCents = 0;
	let mtdCents = 0;
	let teamTier: "basic" | "enterprise" = "basic";

	// null without a workspace or when the summary failed: keep the tier cards renderable with empty spend values.
	const { data: summary } = useSuspenseQuery(creditsTierSummaryQuery(workspaceId));
	if (summary) {
		lastMonthCents = summary.lastMonthCents;
		mtdCents = summary.mtdCents;
		teamTier = summary.teamTier;
	}

	const lastMonth = lastMonthCents / 1_000_000_000;
	const mtd = mtdCents / 1_000_000_000;

	// Tier calculation
	const enterpriseThreshold = 10000;
	const isEnterprise = teamTier === "enterprise";
	const currentTier = HIDE_ENTERPRISE_REFERENCES
		? t("standard")
		: isEnterprise
			? t("enterprise")
			: t("basic");
	const currentFee = 5.0;
	const savingsRate = 0;

	// Progress toward Enterprise (for Basic users)
	const progressPct = isEnterprise
		? 100
		: Math.min(100, (mtd / enterpriseThreshold) * 100);
	const remainingToEnterprise = Math.max(0, enterpriseThreshold - mtd);

	// No delta between Basic and Enterprise top-up fees with current pricing.
	const estimatedSavings = 0;

	return (
		<div className="grid gap-6 md:grid-cols-2">
			{/* Current Tier Card */}
			<Card>
				<CardHeader>
					<CardTitle className="flex items-center justify-between">
						<span>{t("currentTier")}</span>
						<Badge
							variant={isEnterprise ? "default" : "secondary"}
							className={cn(
								"text-sm",
								isEnterprise &&
									"bg-indigo-600 hover:bg-indigo-700 dark:bg-indigo-500"
							)}
						>
							{currentTier}
						</Badge>
					</CardTitle>
				</CardHeader>
				<CardContent className="space-y-4">
					{/* Fee Rate */}
					<div className="flex items-baseline justify-between">
						<span className="text-sm text-muted-foreground">{t("topUpFee")}</span>
						<div className="flex items-baseline gap-1">
							<span className="text-3xl font-bold">{currentFee}%</span>
							{savingsRate > 0 && (
								<span className="text-sm text-emerald-600 dark:text-emerald-400">
									(-{savingsRate}%)
								</span>
							)}
						</div>
					</div>

					{/* Last Month Spend */}
					<div className="flex items-baseline justify-between">
						<span className="text-sm text-muted-foreground">
							{t("lastMonthSpend")}
						</span>
						<span className="font-semibold">{money(lastMonth)}</span>
					</div>

					{/* This Month Progress */}
					{!isEnterprise && (
						<div className="space-y-2">
							<div className="flex items-baseline justify-between text-sm">
								<span className="text-muted-foreground">
									{t("progressThisMonth")}
								</span>
								<span className="font-medium">{progressPct.toFixed(0)}%</span>
							</div>
							<Progress value={progressPct} className="h-2" />
							<p className="text-xs text-muted-foreground">
								{remainingToEnterprise > 0 ? (
									HIDE_ENTERPRISE_REFERENCES ? (
										<>
											{<DisplayMoneyMessage messageKey={"spendMoreToThreshold"} amount={remainingToEnterprise} />}
										</>
									) : (
										<>
											{<DisplayMoneyMessage messageKey={"spendMoreToThreshold"} amount={remainingToEnterprise} />}
										</>
									)
								) : (
										<>{t("thresholdReached")}</>
								)}
							</p>
						</div>
					)}

					{/* Savings for Enterprise */}
					{isEnterprise && estimatedSavings > 0 && (
						<div className="rounded-lg bg-emerald-50 p-3 dark:bg-emerald-950/30">
							<div className="flex items-center gap-2 text-sm">
								<PiggyBank className="h-4 w-4 text-emerald-600 dark:text-emerald-400" />
								<span className="font-medium text-emerald-900 dark:text-emerald-100">
									{<DisplayMoneyMessage messageKey={"savingVsBasic"} amount={estimatedSavings} />}
								</span>
							</div>
						</div>
					)}

					{/* Learn More Link */}
					<Link
						href="https://phaseo.app"
						className="flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground"
					>
						<span>{t("learnPricing")}</span>
						<ExternalLink className="h-3 w-3" />
					</Link>
				</CardContent>
			</Card>

			{/* Spending Trends Card */}
			<Card>
				<CardHeader>
					<CardTitle>{t("spendingTrends")}</CardTitle>
				</CardHeader>
				<CardContent className="space-y-4">
					{/* This Month */}
					<div className="space-y-2">
						<div className="flex items-center justify-between">
							<span className="text-sm text-muted-foreground">{t("thisMonth")}</span>
							<span className="text-2xl font-bold">{money(mtd)}</span>
						</div>
						{lastMonth > 0 && (
							<div className="flex items-center gap-1 text-xs">
								{mtd > lastMonth ? (
									<>
										<TrendingUp className="h-3 w-3 text-emerald-600" />
										<span className="text-emerald-600 dark:text-emerald-400">
											{t("changeVsLastMonth", {
												change: `+${(((mtd - lastMonth) / lastMonth) * 100).toFixed(0)}%`,
											})}
										</span>
									</>
								) : mtd < lastMonth ? (
									<>
										<TrendingDown className="h-3 w-3 text-orange-600" />
										<span className="text-orange-600 dark:text-orange-400">
											{t("changeVsLastMonth", {
												change: `${(((mtd - lastMonth) / lastMonth) * 100).toFixed(0)}%`,
											})}
										</span>
									</>
								) : (
									<span className="text-muted-foreground">
									{t("sameAsLastMonth")}
									</span>
								)}
							</div>
						)}
					</div>

					{/* Last Month */}
					<div className="space-y-1">
						<div className="flex items-center justify-between">
							<span className="text-sm text-muted-foreground">{t("lastMonth")}</span>
							<span className="font-semibold">{money(lastMonth)}</span>
						</div>
					</div>

					{/* Tier Explanation */}
					<div className="rounded-lg border bg-muted/50 p-3">
						<p className="text-sm text-muted-foreground">
							<strong>{t("pricingWorks")}</strong> {t("pricingExplanation")}
						</p>
					</div>

					{/* Grace Period Notice (for Enterprise users at risk) */}
					{!HIDE_ENTERPRISE_REFERENCES && isEnterprise && mtd < enterpriseThreshold && (
						<div className="rounded-lg border border-orange-200 bg-orange-50 p-3 dark:border-orange-900 dark:bg-orange-950/30">
							<p className="text-sm text-orange-900 dark:text-orange-100">
								<strong>{t("headsUp")}</strong> {t("spendingBelowThreshold")}
							</p>
						</div>
					)}
				</CardContent>
			</Card>
		</div>
	);
}
