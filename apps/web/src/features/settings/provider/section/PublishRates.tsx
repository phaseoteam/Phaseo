import { providerReleaseInstant } from "@/lib/providerReleaseTime";
import { Input } from "@/components/ui/input";
import { useDemo } from "./fakeProvider";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import {
	Dialog,
	DialogContent,
	DialogDescription,
	DialogFooter,
	DialogHeader,
	DialogTitle,
} from "@/components/ui/dialog";
import { useInvalidatePrivateSettings } from "@/components/(gateway)/settings/PrivateSettingsQuery";
import { publishProviderRates, scheduleProviderRates } from "@/features/settings/account/providers/actions";
import { useTranslations } from "@/i18n/react";
import type { Publication, Rates } from "./providerSimulation";

export function PublishRates({
	publication,
	tier,
	before,
	after,
}: {
	publication: Publication;
	tier: string;
	before: Rates;
	after: Rates | null;
}) {
	const t = useTranslations("SettingsUI.providerDashboard.hub");
	const catalog = useTranslations("SettingsUI.providerCatalogCopy");
	const demo = useDemo();
	const invalidate = useInvalidatePrivateSettings();
	const [review, setReview] = useState<Rates | null>(null);
	const [busy, setBusy] = useState(false);
	const [start, setStart] = useState("");
	const [end, setEnd] = useState("");
	const [later, setLater] = useState(false);
	const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
	const at = Date.parse(providerReleaseInstant(start, zone) ?? "");
	const until = end ? Date.parse(providerReleaseInstant(end, zone) ?? "") : undefined;
	const [openedAt, setOpenedAt] = useState(0);
	const now = demo?.state.now ?? openedAt;
	const invalid =
		later && (!(at > now) || (until !== undefined && !(until > at)) || (until ?? at) > now + 366 * 86400000);
	const outstanding = publication.schedules?.some(job => job.status === "scheduled" || job.status === "restoring");
	const keys = ["input", "cache", "output"] as const;
	const incompatible = after && (after.cache === null) !== (before.cache === null);
	const { slug, model, version, remote } = publication;
	async function publish() {
		if (!review || busy || invalid || outstanding) return;
		setBusy(true);
		try {
			if (later) {
				const change = { model, tier, version, before, after: review, at, until };
				if (demo) demo.apply({ kind: "schedule", change });
				else {
					await scheduleProviderRates({ data: { slug, change } });
					await invalidate();
				}
				toast.success(catalog("scheduled"));
				setReview(null);
				return;
			}
			if (demo) {
				demo.apply({ kind: "publish", change: { model, tier, version, before, after: review } });
				setReview(null);
				toast.success(t("demoSaved"));
				return;
			}
			const status = await publishProviderRates({ data: { slug, model, tier, version, before, after: review } });
			if (status === "applied") toast.success(t("applied"));
			else if (status === "pending") toast.warning(t("pending"));
			else toast.error(t(status));
			setReview(null);
			if (status !== "unsupported") void invalidate();
		} catch {
			setReview(null);
			if (!demo) void invalidate();
			toast.error(t("failed"));
		} finally {
			setBusy(false);
		}
	}
	return (
		<>
			<Button
				size="sm"
				type="button"
				disabled={outstanding || !after || !!incompatible || !keys.some((k) => before[k] !== after[k])}
				onClick={() => {
					setOpenedAt(Date.now());
					setLater(false);
					setStart("");
					setEnd("");
					setReview(after);
				}}
			>
				{t("review")}
			</Button>
			{outstanding && <p className="text-xs text-muted-foreground">{t("scheduleBusy")}</p>}
			{incompatible && <p className="text-xs text-muted-foreground">{t("unsupported")}</p>}
			<Dialog
				open={!!review}
				onOpenChange={(open) => {
					if (!open && !busy) setReview(null);
				}}
			>
				<DialogContent>
					<DialogHeader>
						<DialogTitle>{t("review")}</DialogTitle>
						<DialogDescription className="break-all">
							{slug} · {model} · {tier}
						</DialogDescription>
					</DialogHeader>
					{review && (
						<Table className="tabular-nums [overflow-wrap:anywhere]">
							<TableHeader>
								<TableRow>
									<TableHead className="text-start">{t("rates")}</TableHead>
									<TableHead className="text-end">{t("current")}</TableHead>
									<TableHead className="text-end">{t("scenario")}</TableHead>
								</TableRow>
							</TableHeader>
							<TableBody>
								{keys
									.filter((k) => before[k] !== review[k])
									.map((k) => (
										<TableRow key={k}>
											<TableHead
												scope="row"
												className="py-2 text-start font-normal text-foreground dark:text-foreground"
											>
												{k === "cache" ? t("cache") : catalog(k)}
											</TableHead>
											<TableCell className="text-end">{before[k]}</TableCell>
											<TableCell className="text-end font-semibold">{review[k]}</TableCell>
										</TableRow>
									))}
							</TableBody>
						</Table>
					)}
					<p className="text-sm">{t("global")}</p>
					{remote && <p className="text-sm text-muted-foreground">{t("override")}</p>}
					{publication.schedules && (
						<div className="space-y-3 text-sm">
							<label className="flex items-center gap-2">
								<input type="checkbox" checked={later} onChange={(e) => setLater(e.target.checked)} />
								{t("schedule")}
							</label>
							{later && (
								<>
									<p className="text-xs text-muted-foreground">
										{t("scheduleHint")} · {zone}
									</p>
									{demo && (
										<Button
											type="button"
											variant="outline"
											size="sm"
											onClick={() => {
												const local = (hours: number) => {
													const d = new Date(now + hours * 3600000);
													return new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
												};
												setStart(local(1));
												setEnd(local(2));
											}}
										>
											+ {t("hours", { n: 1 })} → + {t("hours", { n: 2 })}
										</Button>
									)}
									<label className="block">
										{catalog("availableFrom")}
										<Input type="datetime-local" required value={start} onChange={(e) => setStart(e.target.value)} />
									</label>
									<label className="block">
										{t("restore")}
										<Input type="datetime-local" value={end} onChange={(e) => setEnd(e.target.value)} />
									</label>
									{invalid && start && <p role="alert">{catalog("invalidLocalTime")}</p>}
								</>
							)}
						</div>
					)}
					<DialogFooter>
						<Button type="button" variant="outline" disabled={busy} onClick={() => setReview(null)}>
							{t("cancel")}
						</Button>
						<Button type="button" disabled={busy || invalid || outstanding} onClick={() => void publish()}>
							{t(later ? "schedule" : "publish")}
						</Button>
					</DialogFooter>
				</DialogContent>
			</Dialog>
		</>
	);
}
