import { useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { useLocale, useTranslations } from "@/i18n/react";
import { useInvalidatePrivateSettings } from "@/components/(gateway)/settings/PrivateSettingsQuery";
import { scheduleProviderRates } from "@/features/settings/account/providers/actions";
import { useDemo } from "./fakeProvider";
import type { Schedule } from "./providerDraft";

export function ProviderSchedules({ slug, schedules }: { slug: string; schedules: Schedule[] }) {
	const t = useTranslations("SettingsUI.providerDashboard.hub");
	const c = useTranslations("SettingsUI.providerCatalogCopy");
	const locale = useLocale();
	const reviewStatus = useTranslations("SettingsUI.identity.reviewStatus");
	const dashboard = useTranslations("SettingsUI.providerDashboard");
	const [confirm, setConfirm] = useState<string | null>(null);
	const [busy, set] = useState(false);
	const demo = useDemo();
	const invalidate = useInvalidatePrivateSettings();
	async function update(id: string, kind: "cancel" | "restore") {
		set(true);
		try {
			if (demo) demo.apply({ kind, id });
			else {
				const jobs = await scheduleProviderRates({ data: { slug, change: kind === "cancel" ? { cancel: id } : { restore: id } } });
				const job = jobs.find((row) => row.id === id);
				if (job?.status === "pending") toast.warning(t("pending"));
				if (job?.status === "applied") toast.success(t("applied"));
				await invalidate();
			}
		} catch {
			toast.error(t("failed"));
			if (!demo) void invalidate();
		} finally {
			setConfirm(null);
			set(false);
		}
	}
	const date = (n: number) => new Date(n).toLocaleString(locale);
	return (
		<section className="divide-y rounded-xl border px-5 text-sm">
			<div className="flex items-center justify-between gap-2 py-3">
				<h2 className="font-semibold">{t("schedule")}</h2>
				{!demo && <Button type="button" size="sm" variant="outline" disabled={busy} onClick={() => void invalidate()}>{dashboard("refreshNow")}</Button>}
			</div>
			{schedules.map((job) => (
				<div className="flex flex-wrap items-center gap-3 py-3" key={job.id}>
					<div className="me-auto space-y-1 break-all">
						<p>
							{job.model} · {job.tier} · {date(job.at)}
							{job.status === "scheduled" && job.until ? " → " + date(job.until) : ""}
						</p>
						<p className="text-xs text-muted-foreground">
							{t("rates")} · {c("input")} {job.after.input} · {c("output")} {job.after.output} · {t("cache")}{" "}
							{job.after.cache ?? "—"}
						</p>
					</div>
					<span className={["failed", "restoreFailed"].includes(job.status) ? "text-destructive" : ""}>
						{job.status === "scheduled" ? c("scheduled") : job.status === "cancelled" ? reviewStatus("cancelled") : t(job.status)}
					</span>
					{job.status === "scheduled" && (
						<Button size="sm" disabled={busy} variant="outline" onClick={() => void update(job.id, "cancel")}>
							{t("cancel")}
						</Button>
					)}
					{job.status === "restoring" && (confirm === job.id ? (
						<div className="flex w-full flex-wrap items-center gap-2">
							<p className="me-auto text-xs">{t("global")}</p>
							<Button size="sm" variant="outline" disabled={busy} onClick={() => setConfirm(null)}>{t("cancel")}</Button>
							<Button size="sm" disabled={busy} onClick={() => void update(job.id, "restore")}>{t("publish")}</Button>
						</div>
					) : (
						<Button size="sm" variant="outline" disabled={busy} onClick={() => setConfirm(job.id)}>{t("restoreNow")}</Button>
					))}
				</div>
			))}
		</section>
	);
}
