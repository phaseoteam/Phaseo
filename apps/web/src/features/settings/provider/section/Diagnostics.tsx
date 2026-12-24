import { useState } from "react";
import { useLocale, useTranslations } from "@/i18n/react";
import { Link } from "@/i18n/navigation";
import { Input } from "@/components/ui/input";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { diagnostics } from "./providerMetrics";
import { useDemo } from "./fakeProvider";
import type { Offer, Tier } from "./providerSimulation";

export function Diagnostics({ tier, offer }: { tier: Tier; offer?: Offer }) {
	const t = useTranslations("SettingsUI.providerDashboard.hub");
	const c = useTranslations("SettingsUI.providerCatalogCopy");
	const locale = useLocale();
	const demo = useDemo();
	const key = "provider-alerts:" + JSON.stringify([offer?.slug, offer?.model, tier.tier]);
	const [threshold, set] = useState(() => {
		try {
			if (!demo) return localStorage.getItem(key) ?? "99";
		} catch {
			/* storage disabled */
		}
		return "99";
	});
	const { recent, value, peers, capacity } = diagnostics(tier);
	const percent = (n: number | null) =>
		n == null ? "—" : n.toLocaleString(locale, { style: "percent", maximumFractionDigits: 2 });
	const count = (n: number | null) => n?.toLocaleString(locale, { maximumFractionDigits: 4 }) ?? "—";
	const warning = recent.success != null && !!threshold && recent.success * 100 < Number(threshold);
	const fields = [
		[t("success"), percent(tier.signal ? 1 - tier.signal.failure : null), percent(peers.success)],
		[t("ttft"), count(tier.ttft), count(peers.ttft)],
		[t("speed"), count(tier.speed), count(peers.speed)],
		[c("input") + " USD / 1M", count(tier.rates?.input ?? null), count(peers.input)],
		[c("output") + " USD / 1M", count(tier.rates?.output ?? null), count(peers.output)],
	];
	return (
		<div id="provider-metrics" className="grid scroll-mt-20 gap-5 text-sm lg:grid-cols-2">
			<section className="min-w-0 space-y-3 rounded-xl border p-5">
				<h2 className="font-semibold">
					{t("benchmarks")} · {tier.peers.length}
				</h2>
				<Table className="tabular-nums">
					<TableHeader>
						<TableRow>
							<TableHead>{t("benchmarks")}</TableHead>
							<TableHead className="text-end">{t("current")}</TableHead>
							<TableHead className="text-end">{t("median")}</TableHead>
						</TableRow>
					</TableHeader>
					<TableBody>
						{fields.map(([label, own, peer]) => (
							<TableRow key={label}>
								<TableCell className="whitespace-normal">{label}</TableCell>
								<TableCell className="text-end">{own}</TableCell>
								<TableCell className="text-end text-muted-foreground">{peer}</TableCell>
							</TableRow>
						))}
					</TableBody>
				</Table>
				<div className="flex flex-wrap justify-between gap-2 text-xs text-muted-foreground">
					<span>
						{t("p95")} · {count(tier.p95)}
					</span>
					<span>
						{t("completed")} · {count(tier.completed)} / {count(tier.demand)}
					</span>
				</div>
				{tier.recent && (
					<div className="space-y-2 border-t pt-3 text-xs tabular-nums">
						<p className="text-muted-foreground">{t("sample")}</p>
						{(
							[
								["firstTry", tier.recent.first, tier.recent.firstOk],
								["retry", tier.recent.retries, tier.recent.retryOk],
							] as const
						).map(([label, total, ok]) => (
							<div key={label} className="grid grid-cols-[1fr_1fr_auto] items-center gap-3">
								<span>{t(label)}</span>
								<div className="h-2 rounded bg-muted">
									<div
										className="h-full rounded bg-chart-3"
										style={{ width: (total ? (ok / total) * 100 : 0) + "%" }}
									/>
								</div>
								<span>
									{count(ok)} / {count(total)}
								</span>
							</div>
						))}
					</div>
				)}
			</section>
			<div className="min-w-0 space-y-4">
				<section className="space-y-2 rounded-xl border p-5">
					<h2 className="font-semibold">{t("revenue")}</h2>
					<p className="text-2xl font-semibold tabular-nums">
						{value?.toLocaleString(locale, { style: "currency", currency: "USD" }) ?? "—"}
					</p>
					<p>
						{c("input")} · {count(tier.inputTokens)}　{c("output")} · {count(tier.outputTokens)}
					</p>
					<p className="text-xs text-muted-foreground">{t("revenueHint")}</p>
				</section>
				<section className="space-y-3 rounded-xl border p-5">
					<label className="flex items-center justify-between gap-3 font-medium">
						{t("alerts")}
						<Input
							className="w-20"
							type="number"
							min={0}
							max={100}
							step="any"
							value={threshold}
							onChange={(e) => {
								const v = e.target.value;
								if (!e.target.validity.valid) return;
								set(v);
								try {
									if (!demo) localStorage.setItem(key, v);
								} catch {
									/* session only */
								}
							}}
						/>
					</label>
					<p role={warning ? "alert" : "status"} className={warning ? "font-semibold text-destructive" : ""}>
						{warning && t("warning") + " · "}
						{t("success")} {percent(recent.success)} · {t("capacity")} {percent(capacity)}
					</p>
					<div className="flex flex-wrap gap-x-4 gap-y-2 text-xs font-medium text-primary">
						{!demo && offer && (
							<Link
								href={
									"/settings/provider/models?" +
									new URLSearchParams({ provider: offer.slug, model: offer.model, tier: tier.tier })
								}
							>
								{c("limits")}
							</Link>
						)}
						<a href="#pricing-simulator">{t("simulator")}</a>
						<a
							download="provider-metrics.json"
							href={
								"data:application/json;charset=utf-8," +
								encodeURIComponent(JSON.stringify({ synthetic: !!demo, offer, tier, estimatedUsd: value }, null, 2))
							}
						>
							JSON ↓
						</a>
					</div>
				</section>
			</div>
		</div>
	);
}
