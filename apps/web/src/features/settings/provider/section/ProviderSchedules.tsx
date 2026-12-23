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
	const [busy, set] = useState(false);
	const demo = useDemo();
	const invalidate = useInvalidatePrivateSettings();
	async function cancel(id: string) {
		set(true);
		try {
			if (demo) demo.apply({ kind: "cancel", id });
			else {
				await scheduleProviderRates({ data: { slug, change: { cancel: id } } });
				await invalidate();
			}
		} catch {
			toast.error(t("failed"));
		} finally {
			set(false);
		}
	}
	const date = (n: number) => new Date(n).toLocaleString(locale);
	return (
		<section className="divide-y rounded-xl border px-5 text-sm">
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
						{job.status === "scheduled" ? c("scheduled") : t(job.status)}
					</span>
					{job.status === "scheduled" && (
						<Button size="sm" disabled={busy} variant="outline" onClick={() => void cancel(job.id)}>
							{t("cancel")}
						</Button>
					)}
				</div>
			))}
		</section>
	);
}
