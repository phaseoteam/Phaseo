import { PublishRates } from "./PublishRates";
import { useState } from "react";
import { RotateCcw } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { useLocale, useTranslations } from "@/i18n/react";
import { adjustRates, initialDraft, simulate, type Draft, type Publication, type Tier } from "./providerSimulation";

export function PricingSimulator({ tier, publication }: { tier: Tier; publication?: Publication }) {
	const t = useTranslations("SettingsUI.providerDashboard.hub");
	return <section id="pricing-simulator" className="scroll-mt-20 space-y-5 rounded-xl border p-4 sm:p-5 [overflow-wrap:anywhere]">
		<h2 className="font-semibold">{t("simulator")}</h2>
		{tier.rates ? <Scenario publication={publication} tier={tier} initial={initialDraft(tier, tier.rates)} />
			: <p className="text-sm text-muted-foreground">{t("noRates")}</p>}
	</section>;
}

function Scenario({ tier, initial, publication }: { tier: Tier; initial: Draft; publication?: Publication }) {
	const t = useTranslations("SettingsUI.providerDashboard.hub");
	const catalog = useTranslations("SettingsUI.providerCatalogCopy");
	const locale = useLocale();
	const identity = useTranslations("SettingsUI.identity");
	const [draft, setDraft] = useState(initial);
	const [discount, setDiscount] = useState("");
	const validDiscount = discount === "" || (/^\d+(?:\.\d{1,2})?$/.test(discount) && Number(discount) <= 100);
	function adjust(value: string) {
		setDiscount(value);
		const rates = adjustRates(initial, -Math.round(Number(value) * 100));
		if (rates) setDraft({ ...draft, ...rates });
	}
	const result = validDiscount ? simulate(tier, draft) : null;
	const price = new Intl.NumberFormat(locale, { style: "currency", currency: "USD", maximumFractionDigits: 6 });
	const percent = new Intl.NumberFormat(locale, { style: "percent", maximumFractionDigits: 2 });
	function field(key: keyof Draft, label: string) {
		const tokens = key === "prompt" || key === "completion";
		return <label className="flex min-w-0 flex-col justify-between gap-1.5 text-xs text-muted-foreground">
			<span className="block">{label}</span>
			<Input type="number" required={key !== "cache"} min={tokens ? 1 : key === "ttft" || key === "speed" ? 0.001 : 0}
				max={key === "hit" ? 100 : tokens ? 1e8 : 1e9} step={tokens ? 1 : "any"}
				placeholder={key === "cache" ? draft.input : undefined}
				value={draft[key]} onChange={event => {
					if (key === "input" || key === "output" || key === "cache") setDiscount("");
					setDraft({ ...draft, [key]: event.target.value });
				}}
				className="text-foreground tabular-nums invalid:border-destructive max-sm:min-h-9" />
		</label>;
	}
	const fieldGroup = "grid min-w-0 gap-2 sm:grid-cols-3 max-sm:[&>label]:grid max-sm:[&>label]:grid-cols-2 max-sm:[&>label]:items-center";
	return <div className="grid grid-cols-1 gap-6 xl:grid-cols-2">
		<div className="space-y-5">
			<fieldset className={fieldGroup}>
				<legend className="mb-2 text-sm font-medium">{t("rates")}</legend>
				{field("input", catalog("input"))}{field("cache", t("cache"))}{field("output", catalog("output"))}
			</fieldset>
			<div className="grid grid-cols-5 items-center gap-1.5 sm:-mt-2 sm:flex sm:flex-wrap" role="group" aria-label={t("rates")}>
				<label className="col-span-full grid grid-cols-2 items-center gap-1.5 text-xs sm:me-2 sm:flex">
					{identity("discount")} %
					<Input type="number" min={0} max={100} step={0.01} placeholder="0"
						className="h-9 tabular-nums sm:h-8 sm:w-24" value={discount} aria-invalid={!validDiscount}
						onChange={event => adjust(event.target.value)} />
				</label>
				{[-0.2, -0.1, 0, 0.1, 0.2].map(change => {
					const label = new Intl.NumberFormat(locale, { style: "percent", signDisplay: "exceptZero" }).format(change);
					return <Button type="button" key={change} size="sm" variant="outline" className="min-w-0 px-1 text-xs max-sm:min-h-9 sm:h-7 sm:px-2"
						aria-label={t("rates") + " " + label}
						onClick={() => {
							setDiscount(change < 0 ? String(-change * 100) : "");
							setDraft({ ...draft, ...adjustRates(initial, change * 10000) });
						}}>
						{label}
					</Button>;
				})}
			</div>
			<fieldset className={fieldGroup}>
				<legend className="mb-2 text-sm font-medium">{t("workload")} · {tier.mix ? t("average") : t("default")}</legend>
				{field("prompt", catalog("input"))}{field("hit", t("hit") + " · " + (tier.cachePct1h == null ? t("default") : t("hours", { n: 1 })))}{field("completion", catalog("output"))}
			</fieldset>
			{tier.signal && tier.textActive && tier.peers.length > 0 && tier.peers.length + 1 === tier.poolSize &&
				<div className="grid grid-cols-2 gap-2">{field("ttft", t("ttft"))}{field("speed", t("speed"))}</div>}
			<div className="flex flex-wrap gap-2 max-sm:[&>button]:flex-1 max-sm:[&>button]:min-h-9">
				<Button type="button" size="sm" variant="outline" onClick={() => { setDiscount(""); setDraft(initial); }}><RotateCcw className="size-3.5" />{t("reset")}</Button>
				{publication && tier.rates && <PublishRates publication={publication} tier={tier.tier} before={tier.rates}
					after={result ? { input: Number(draft.input), output: Number(draft.output), cache: draft.cache === "" ? null : Number(draft.cache) } : null} />}
			</div>
		</div>
		<div className="min-w-0 space-y-4 rounded-lg bg-muted/40 p-4 sm:p-5">
			<div aria-live="polite" className="space-y-4">
				{!result ? <p role="alert" className="text-sm text-destructive">{t("invalid")}</p> : <>
					<h3 className="text-sm font-medium">{t("bill")}</h3>
					<div className="flex flex-wrap items-baseline justify-between gap-2 tabular-nums">
						<div><div className="text-xs text-muted-foreground">{t("current")}</div>
							<span className="text-xl font-semibold">{price.format(result.base.cost * 1000)}</span></div>
						<div><div className="text-xs text-muted-foreground">{t("scenario")}</div>
							<span className="text-xl font-semibold">{price.format(result.scenario.cost * 1000)}</span></div>
					</div>
					<div className="space-y-3 border-t pt-4">
						<h3 className="text-sm font-medium">{t("estimate")}</h3>
						{result.base.share == null || result.scenario.share == null
							? <p className="text-sm text-muted-foreground">{t("noEstimate")}</p>
							: [result.base.share, result.scenario.share].map((share, i) => <div key={i}>
								<div className="mb-1 flex justify-between text-sm"><span>{i ? t("scenario") : t("current")}</span>
									<strong className="tabular-nums">{percent.format(share)}</strong></div>
								<div className="h-2 overflow-hidden rounded-full bg-muted">
									<div className={i ? "h-full bg-chart-3" : "h-full bg-muted-foreground/60"} style={{ width: share * 100 + "%" }} />
								</div>
							</div>)}
					</div>
				</>}
			</div>
			<p className="text-xs leading-relaxed text-muted-foreground">{t("assumptions", { count: tier.poolSize })}</p>
		</div>
	</div>;
}
