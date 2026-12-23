import { useDemo } from "./fakeProvider";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Badge } from "@/components/ui/badge";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { useInvalidatePrivateSettings } from "@/components/(gateway)/settings/PrivateSettingsQuery";
import { changeProviderExperiment } from "@/features/settings/account/providers/actions";
import { useLocale, useTranslations } from "@/i18n/react";
import type { ExperimentEdit, ExperimentReport, Offer } from "./providerSimulation";

const splits = [1, 5, 10, 25, 50] as const;

export function ProviderExperiment({ offer, initial, unavailable }: { offer: Offer; initial?: ExperimentReport; unavailable?: boolean }) {
	const t = useTranslations("SettingsUI.providerDashboard.hub");
	const dashboard = useTranslations("SettingsUI.providerDashboard");
	const locale = useLocale();
	const demo = useDemo();
	const invalidate = useInvalidatePrivateSettings();
	const [report, setReport] = useState(initial);
	const [pct, setPct] = useState<typeof splits[number]>(5);
	const [confirm, setConfirm] = useState<"start" | "promote" | null>(null);
	const [busy, setBusy] = useState(false);
	const active = report?.status === "running" || report?.status === "promoted";
	const share = report?.status === "promoted" ? 100 : active ? report?.pct ?? 0 : pct;

	async function apply(action: ExperimentEdit["action"]) {
		if (!report || busy) return;
		setBusy(true);
		const base = { model: offer.model, revision: report.revision };
		const edit: ExperimentEdit = action === "start" ? { ...base, action, pct } : { ...base, action };
		try {
			const updated = demo ? demo.apply({ kind: "experiment", edit }).experiments[offer.model] : await changeProviderExperiment({ data: { slug: offer.slug, edit } });
			setReport(updated);
			setConfirm(null);
			if (!demo) void invalidate();
		} catch {
			setConfirm(null);
			toast.error(t("failed"));
			if (!demo) void invalidate();
		} finally { setBusy(false); }
	}

	const percent = new Intl.NumberFormat(locale, { style: "percent", maximumFractionDigits: 2, signDisplay: "exceptZero" });
	const stats = [
		["sessions", (row: ExperimentReport["a"]) => row.sessions.toLocaleString(locale)],
		["observed", (row: ExperimentReport["a"]) => (row.completed + (row.cancelled ?? 0)).toLocaleString(locale) + " / " + row.assigned.toLocaleString(locale)],
		["streams", (row: ExperimentReport["a"]) => (row.streams ?? 0).toLocaleString(locale)],
		["cancelled", (row: ExperimentReport["a"]) => (row.cancelled ?? 0).toLocaleString(locale)],
		["streamTtft", (row: ExperimentReport["a"]) => row.ttft?.toLocaleString(locale) ?? "—"],
		["success", (row: ExperimentReport["a"]) => row.completed ? (row.successes / row.completed).toLocaleString(locale, { style: "percent", maximumFractionDigits: 2 }) : "—"],
		["rateLimits", (row: ExperimentReport["a"]) => row.limited.toLocaleString(locale)],
		["p95", (row: ExperimentReport["a"]) => row.p95?.toLocaleString(locale) ?? "—"],
		["speed", (row: ExperimentReport["a"]) => row.speed?.toLocaleString(locale, { maximumFractionDigits: 1 }) ?? "—"],
	] as const;
	return <section id="provider-experiments" className="scroll-mt-20 min-w-0 space-y-5 rounded-xl border p-4 sm:p-5">
		<div className="flex flex-wrap items-center justify-between gap-2">
			<h2 className="font-semibold">{t("experiments")}</h2>
			{report && <Badge role="status" variant={report.status === "safety" ? "destructive" : active ? "secondary" : "outline"}>{t(report.status)}</Badge>}
		</div>
		{!report ? <div className="flex flex-wrap items-center gap-3 text-sm text-muted-foreground">
			{t(unavailable ? "experimentUnavailable" : "unregistered")}
			{unavailable && <Button type="button" variant="outline" size="sm" onClick={() => void invalidate()}>{dashboard("refreshNow")}</Button>}
		</div> : <>
			<p className="text-sm text-muted-foreground">{t("pilot")}</p>
			<div className="space-y-3">
				<div className="flex flex-wrap items-center justify-between gap-2 text-sm">
					<span>{!active && t("scenario") + " · "}{t("allocation")}</span>
					{!active && <ToggleGroup type="single" variant="outline" spacing={0} value={String(pct)}
						aria-label={t("allocation")} disabled={busy || !!confirm} className="max-w-full"
						onValueChange={value => {
							const split = splits.find(n => String(n) === value);
							if (split) setPct(split);
						}}>
						{splits.map(n => <ToggleGroupItem className="min-w-0 px-2 sm:px-3" key={n} value={String(n)}>{n}%</ToggleGroupItem>)}
					</ToggleGroup>}
				</div>
				<div aria-hidden="true" className="flex h-2 overflow-hidden rounded-full"><span className="bg-chart-2" style={{ width: 100 - share + "%" }} />
					<span className="bg-chart-5" style={{ width: share + "%" }} /></div>
				<div className="flex flex-wrap justify-between gap-3 break-all font-mono text-xs">
					<span>A · {report.control} · {100 - share}%</span><span>B · {report.challenger} · {share}%</span>
				</div>
			</div>
			{report.started && <>
				<div className="flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground">
					<span>{new Date(report.started).toLocaleString(locale)} · B {report.pct}%</span>
					<Button type="button" variant="outline" size="sm" disabled={busy} onClick={() => demo ? demo.apply({ kind: "advance" }) : void invalidate()}>{dashboard("refreshNow")}</Button>
				</div>
				<Table className="table-fixed tabular-nums [overflow-wrap:anywhere]">
					<TableHeader><TableRow><TableHead scope="col" className="w-[48%] text-start">{t("results")}</TableHead><TableHead scope="col" className="text-end">A</TableHead><TableHead scope="col" className="text-end">B</TableHead></TableRow></TableHeader>
					<TableBody>{stats.map(([key, format]) => <TableRow key={key}>
						<TableHead scope="row" className="h-auto py-2 text-start font-normal text-foreground dark:text-foreground">{t(key)}</TableHead>
						<TableCell className="text-end">{format(report.a)}</TableCell><TableCell className="text-end">{format(report.b)}</TableCell>
					</TableRow>)}</TableBody>
				</Table>
				{report.interval && <p className="text-xs text-muted-foreground">{t("interval")} · {percent.format(report.interval.low)} … {percent.format(report.interval.high)}</p>}
			</>}
			<p className="text-xs leading-relaxed text-muted-foreground">{t("safeguards")}</p>
			<div className="flex flex-wrap gap-2">
				{active && <Button type="button" variant="outline" disabled={busy} onClick={() => void apply("stop")}>{t("stop")}</Button>}
				{!active ? <Button type="button" disabled={busy} onClick={() => setConfirm("start")}>{t("start")}</Button>
					: report.status === "running" && <Button type="button" disabled={busy || !report.canPromote} onClick={() => setConfirm("promote")}>{t("promote")}</Button>}
			</div>
			<Dialog open={!!confirm} onOpenChange={open => { if (!open && !busy) setConfirm(null); }}>
				<DialogContent>
					<DialogHeader>
						<DialogTitle>{confirm === "promote" ? t("promote") : t("start")}</DialogTitle>
						<DialogDescription className="break-all">{offer.slug} · {offer.model} · B {confirm === "start" ? pct : 100}%</DialogDescription>
					</DialogHeader>
					<p className="text-sm">{t("pilot")}</p>
					<DialogFooter>
						<Button type="button" variant="outline" disabled={busy} onClick={() => setConfirm(null)}>{t("cancel")}</Button>
						<Button type="button" disabled={busy} onClick={() => confirm && void apply(confirm)}>{t("confirm")}</Button>
					</DialogFooter>
				</DialogContent>
			</Dialog>
		</>}
	</section>;
}
