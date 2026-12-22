import { useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { useInvalidatePrivateSettings } from "@/components/(gateway)/settings/PrivateSettingsQuery";
import { changeProviderExperiment } from "@/features/settings/account/providers/actions";
import { useLocale, useTranslations } from "@/i18n/react";
import type { ExperimentEdit, ExperimentReport, Offer } from "./providerSimulation";

export function ProviderExperiment({ offer, initial }: { offer: Offer; initial?: ExperimentReport }) {
	const t = useTranslations("SettingsUI.providerDashboard.hub");
	const dashboard = useTranslations("SettingsUI.providerDashboard");
	const locale = useLocale();
	const invalidate = useInvalidatePrivateSettings();
	const [report, setReport] = useState(initial);
	const [pct, setPct] = useState<1 | 5 | 10 | 25 | 50>(5);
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
			const updated = await changeProviderExperiment({ data: { slug: offer.slug, edit } });
			setReport(updated);
			setConfirm(null);
			void invalidate();
		} catch {
			toast.error(t("failed"));
		} finally { setBusy(false); }
	}

	const percent = new Intl.NumberFormat(locale, { style: "percent", maximumFractionDigits: 2, signDisplay: "exceptZero" });
	const stats = [
		["sessions", (row: ExperimentReport["a"]) => row.sessions.toLocaleString(locale)],
		["observed", (row: ExperimentReport["a"]) => row.completed.toLocaleString(locale) + " / " + row.assigned.toLocaleString(locale)],
		["success", (row: ExperimentReport["a"]) => row.completed ? (row.successes / row.completed).toLocaleString(locale, { style: "percent", maximumFractionDigits: 2 }) : "—"],
		["limited", (row: ExperimentReport["a"]) => row.limited.toLocaleString(locale)],
		["p95", (row: ExperimentReport["a"]) => row.p95?.toLocaleString(locale) ?? "—"],
		["speed", (row: ExperimentReport["a"]) => row.speed?.toLocaleString(locale, { maximumFractionDigits: 1 }) ?? "—"],
	] as const;
	return <section className="space-y-4 border-t pt-6">
		<div className="flex flex-wrap items-center justify-between gap-2">
			<h2 className="text-lg font-semibold">{t("experiments")}</h2>
			{report && <span role="status" className="rounded-md bg-muted px-2 py-1 text-xs">{t(report.status)}</span>}
		</div>
		{!report ? <p className="text-sm text-muted-foreground">{t("unregistered")}</p> : <>
			<p className="text-sm text-muted-foreground">{t("pilot")}</p>
			<div className="flex flex-wrap items-center justify-between gap-2 text-sm">
				<span>{!active && t("scenario") + " · "}{t("allocation")}</span>
				{!active && <div className="flex flex-wrap gap-1">{([1, 5, 10, 25, 50] as const).map(n =>
					<Button key={n} type="button" size="sm" disabled={busy || !!confirm} variant={pct === n ? "default" : "outline"}
						aria-pressed={pct === n} onClick={() => setPct(n)}>{n}%</Button>)}</div>}
			</div>
			<div className="flex h-2 overflow-hidden rounded-full"><span className="bg-sky-600" style={{ width: 100 - share + "%" }} />
				<span className="bg-emerald-600" style={{ width: share + "%" }} /></div>
			<div className="flex flex-wrap justify-between gap-3 break-all text-sm font-medium">
				<span>A · {report.control} · {100 - share}%</span><span>B · {report.challenger} · {share}%</span>
			</div>
			{report.started && <>
				<div className="flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground">
					<span>{new Date(report.started).toLocaleString(locale)} · B {report.pct}%</span>
					<Button type="button" variant="outline" size="sm" disabled={busy} onClick={() => void invalidate()}>{dashboard("refreshNow")}</Button>
				</div>
				<table className="w-full text-sm tabular-nums">
					<thead><tr><th scope="col" className="text-start">{t("traffic")}</th><th scope="col" className="text-end">A</th><th scope="col" className="text-end">B</th></tr></thead>
					<tbody>{stats.map(([key, format]) => <tr key={key} className="border-t">
						<th scope="row" className="py-1.5 text-start font-normal">{t(key)}</th>
						<td className="text-end">{format(report.a)}</td><td className="text-end">{format(report.b)}</td>
					</tr>)}</tbody>
				</table>
				{report.interval && <p className="text-xs text-muted-foreground">{t("interval")} · {percent.format(report.interval.low)} … {percent.format(report.interval.high)}</p>}
			</>}
			<p className="text-xs text-muted-foreground">{t("safeguards")}</p>
			{confirm && <p role="alert" className="text-sm font-medium">{t("confirm")} · {offer.slug} · {offer.model} · B {confirm === "start" ? pct : 100}%</p>}
			<div className="flex flex-wrap gap-2">
				{active && <Button type="button" variant="outline" disabled={busy} onClick={() => void apply("stop")}>{t("stop")}</Button>}
				{confirm ? <>
					<Button type="button" variant="outline" disabled={busy} onClick={() => setConfirm(null)}>{t("cancel")}</Button>
					<Button type="button" disabled={busy} onClick={() => void apply(confirm)}>{t("confirm")}</Button>
				</> : !active ? <Button type="button" disabled={busy} onClick={() => setConfirm("start")}>{t("start")}</Button>
					: report.status === "running" && <Button type="button" disabled={busy || !report.canPromote} onClick={() => setConfirm("promote")}>{t("promote")}</Button>}
			</div>
		</>}
	</section>;
}
