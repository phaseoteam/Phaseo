import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { useInvalidatePrivateSettings } from "@/components/(gateway)/settings/PrivateSettingsQuery";
import { publishProviderRates } from "@/features/settings/account/providers/actions";
import { useTranslations } from "@/i18n/react";
import type { Publication, Rates } from "./providerSimulation";

export function PublishRates({ publication, tier, before, after }: {
	publication: Publication; tier: string; before: Rates; after: Rates | null;
}) {
	const t = useTranslations("SettingsUI.providerDashboard.hub");
	const catalog = useTranslations("SettingsUI.providerCatalogCopy");
	const invalidate = useInvalidatePrivateSettings();
	const [review, setReview] = useState<Rates | null>(null);
	const [busy, setBusy] = useState(false);
	const keys = ["input", "cache", "output"] as const;
	const incompatible = after && (after.cache === null) !== (before.cache === null);
	const { slug, model, version, remote } = publication;
	async function publish() {
		if (!review || busy) return;
		setBusy(true);
		try {
			const status = await publishProviderRates({ data: { slug, model, tier, version, before, after: review } });
			if (status === "applied") toast.success(t("applied"));
			else if (status === "pending") toast.warning(t("pending"));
			else toast.error(t(status));
			setReview(null);
			if (status !== "unsupported") void invalidate();
		} catch {
			toast.error(t("failed"));
		} finally { setBusy(false); }
	}
	return <>
		<Button size="sm" type="button" disabled={!after || !!incompatible || !keys.some(k => before[k] !== after[k])}
			onClick={() => setReview(after)}>{t("review")}</Button>
		{incompatible && <p className="text-xs text-muted-foreground">{t("unsupported")}</p>}
		<Dialog open={!!review} onOpenChange={open => { if (!open && !busy) setReview(null); }}>
			<DialogContent>
				<DialogHeader>
					<DialogTitle>{t("review")}</DialogTitle>
					<DialogDescription className="break-all">{slug} · {model} · {tier}</DialogDescription>
				</DialogHeader>
				{review && <Table className="tabular-nums [overflow-wrap:anywhere]">
					<TableHeader><TableRow><TableHead className="text-start">{t("rates")}</TableHead><TableHead className="text-end">{t("current")}</TableHead><TableHead className="text-end">{t("scenario")}</TableHead></TableRow></TableHeader>
					<TableBody>{keys.filter(k => before[k] !== review[k]).map(k => <TableRow key={k}>
						<TableHead scope="row" className="py-2 text-start font-normal text-foreground dark:text-foreground">{k === "cache" ? t("cache") : catalog(k)}</TableHead>
						<TableCell className="text-end">{before[k]}</TableCell><TableCell className="text-end font-semibold">{review[k]}</TableCell>
					</TableRow>)}</TableBody>
				</Table>}
				<p className="text-sm">{t("global")}</p>
				{remote && <p className="text-sm text-muted-foreground">{t("override")}</p>}
				<DialogFooter>
					<Button type="button" variant="outline" disabled={busy} onClick={() => setReview(null)}>{t("cancel")}</Button>
					<Button type="button" disabled={busy} onClick={() => void publish()}>{t("publish")}</Button>
				</DialogFooter>
			</DialogContent>
		</Dialog>
	</>;
}
