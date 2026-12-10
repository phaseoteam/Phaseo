import { useSuspenseQuery } from "@tanstack/react-query";
import { useTranslations } from "@/i18n/react";
import { getTranslations } from "@/i18n/server";
import { formatUsd } from "@phaseo/app-kit/format";
import { Progress } from "@/components/ui/progress";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { growthFunnelQuery } from "../internalAdmin.functions";

export async function getGrowthMetadata() {
	const t = await getTranslations("SettingsUI");
	return { title: t("growthFunnel.title"), robots: { index: false, follow: false } };
}

// The admin gate (requireInternalAdmin) runs in the route's beforeLoad; the server
// function re-checks it before returning the funnel.
export default function GrowthPage() {
	const t = useTranslations("SettingsUI");
	const { data } = useSuspenseQuery(growthFunnelQuery());
	const current = data.weeks[0];
	const mrr = current?.mrr_usd ?? 0;
	const target = data.mrr_target_usd;

	const header = "h-auto px-3 py-2 text-left font-medium text-muted-foreground dark:text-muted-foreground";
	const number = "px-3 py-2 text-right tabular-nums";
	const numberHeader = `${header} text-right`;
	return <div className="container mx-auto max-w-6xl space-y-6 px-4 py-8">
		<header className="space-y-2">
			<h1 className="text-2xl font-semibold">{t("growthFunnel.title")}</h1>
			<p className="text-sm text-muted-foreground">{t("growthFunnel.description")}</p>
		</header>

		<section className="grid gap-4 sm:grid-cols-2">
			<div className="space-y-3 rounded-md border p-4">
				<div className="text-sm text-muted-foreground">{t("growthFunnel.mrr")}</div>
				<div className="flex items-baseline gap-2">
					<span className="text-3xl font-semibold tabular-nums">{formatUsd(mrr)}</span>
					<span className="text-sm text-muted-foreground">{t("growthFunnel.target", { amount: formatUsd(target) })}</span>
				</div>
				<Progress value={target > 0 ? Math.min(100, (mrr / target) * 100) : 0} aria-label={t("growthFunnel.mrr")} />
				<p className="text-xs text-muted-foreground">{t("growthFunnel.mrrHelp")}</p>
			</div>
			<div className="space-y-3 rounded-md border p-4">
				<div className="text-sm text-muted-foreground">{t("growthFunnel.payingWorkspaces")}</div>
				<div className="text-3xl font-semibold tabular-nums">{current?.paying_workspaces_30d ?? 0}</div>
				<p className="text-xs text-muted-foreground">{t("growthFunnel.subscriptions", { count: current?.subscriptions_active ?? 0 })}</p>
			</div>
		</section>

		{data.weeks.length === 0 ? <p className="text-sm text-muted-foreground">{t("growthFunnel.none")}</p> :
			<div className="overflow-x-auto rounded-md border">
				<Table wrapInContainer={false} className="min-w-[840px]">
					<TableHeader className="border-b bg-muted/40 text-xs text-muted-foreground">
						<TableRow className="hover:bg-transparent dark:hover:bg-transparent">
							<TableHead scope="col" className={header}>{t("growthFunnel.week")}</TableHead>
							<TableHead scope="col" className={numberHeader}>{t("growthFunnel.signups")}</TableHead>
							<TableHead scope="col" className={numberHeader}>{t("growthFunnel.newWorkspaces")}</TableHead>
							<TableHead scope="col" className={numberHeader}>{t("growthFunnel.firstKeys")}</TableHead>
							<TableHead scope="col" className={numberHeader}>{t("growthFunnel.firstRequests")}</TableHead>
							<TableHead scope="col" className={numberHeader}>{t("growthFunnel.firstTopUps")}</TableHead>
							<TableHead scope="col" className={numberHeader}>{t("growthFunnel.topUps")}</TableHead>
							<TableHead scope="col" className={numberHeader}>{t("growthFunnel.mrrAtWeekEnd")}</TableHead>
						</TableRow>
					</TableHeader>
					<TableBody>
						{data.weeks.map((week, index) => <TableRow key={week.week_start}>
							<TableCell className="px-3 py-2 whitespace-nowrap">
								{week.week_start}
								{index === 0 && <span className="ml-2 text-xs text-muted-foreground">{t("growthFunnel.currentWeek")}</span>}
							</TableCell>
							<TableCell className={number}>{week.signups}</TableCell>
							<TableCell className={number}>{week.new_workspaces}</TableCell>
							<TableCell className={number}>{week.first_keys}</TableCell>
							<TableCell className={number}>{week.first_requests}</TableCell>
							<TableCell className={number}>{week.first_top_ups}</TableCell>
							<TableCell className={number}>{formatUsd(week.top_ups_usd)}</TableCell>
							<TableCell className={number}>{formatUsd(week.mrr_usd)}</TableCell>
						</TableRow>)}
					</TableBody>
				</Table>
			</div>}
	</div>;
}
