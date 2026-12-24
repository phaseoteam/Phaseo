import { ProviderSchedules } from "./ProviderSchedules";
import { Opportunities } from "./Opportunities";
import { Diagnostics } from "./Diagnostics";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { SearchableSelect } from "@/components/ui/searchable-select";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { Badge } from "@/components/ui/badge";
import { ProviderExperiment } from "./ProviderExperiment";
import { useState, type ReactNode } from "react";
import { parseAsString, useQueryStates } from "nuqs";
import { Link } from "@/i18n/navigation";
import { useLocale, useTranslations } from "@/i18n/react";
import { PrivateSettingsQuery } from "@/components/(gateway)/settings/PrivateSettingsQuery";
import SettingsPageHeader from "@/components/(gateway)/settings/SettingsPageHeader";
import type { SettingsProviderOnboardingInitialData } from "@/lib/fetchers/internal/settingsTypes";
import { PricingSimulator } from "./PricingSimulator";
import { trafficTotals, type HubReport, type Offer, type Tier } from "./providerSimulation";

export function Picker({ label, value, options, onChange, status }: {
	label: string; status?: ReactNode; value: string; options: { id: string; name?: string }[]; onChange: (id: string) => void;
}) {
	return <div className="flex min-w-0 flex-1 flex-col gap-1.5">
		<div className="flex flex-wrap items-center justify-between gap-1 text-xs font-medium text-muted-foreground">{label}{status}</div>
		<SearchableSelect value={value} label={label} onValueChange={onChange} triggerClassName="min-h-10 sm:min-h-9"
			options={options.map(({ id, name }) => ({ value: id, label: name || id }))} />
	</div>;
}

export function ProviderHub({ data }: { data: SettingsProviderOnboardingInitialData }) {
	const t = useTranslations("SettingsUI");
	const locale = useLocale();
	const [filters, set] = useQueryStates({ provider: parseAsString, model: parseAsString, tier: parseAsString }, { shallow: true, scroll: false });
	const providers = [...new Map(data.catalogProviders.map(p => [p.provider_slug, p])).values()].filter(p => data.isAdmin || (p.canManageCatalog && data.linkedProviders.some(link =>
		link.provider_slug === p.provider_slug && link.status === "active" && ["owner", "admin", "editor"].includes(link.role))));
	const slug = (providers.find(p => p.provider_slug === filters.provider) ?? providers[0])?.provider_slug;
	const source = data.syncSources.find(item => item.provider_slug === slug);
	const path = `/api/account/settings/provider-onboarding/catalog/${encodeURIComponent(slug)}/hub` as const;
	return <div className="w-full max-w-6xl space-y-8">
		<SettingsPageHeader title={t("providerDashboard.hub.title")} actions={<nav className="flex flex-wrap gap-x-4 gap-y-2 text-sm font-medium text-muted-foreground">
			{data.isAdmin && <Link className="text-primary hover:underline" href="/settings/provider/hub?demo=fake">Fake Provider</Link>}
			{slug && <a className="text-primary underline-offset-4 hover:underline" href="#pricing-simulator">{t("providerDashboard.hub.simulator")}</a>}
			<Link className="hover:underline" href={"/settings/provider/models?" + new URLSearchParams({ provider: slug ?? "", model: filters.model ?? "", tier: filters.tier ?? "" })}>{t("internalMainCopy.yourModels")}</Link>
			<Link className="hover:underline" href="/settings/provider/integrations">{t("internalMainCopy.integrations")}</Link>
			<Link className="hover:underline" href="/settings/provider/review">{t("providerDashboard.profile")}</Link>
		</nav>} />
		{!slug ? <p>{t("providerDashboard.hub.access")}</p> : <>
			{source && <div className="flex flex-wrap items-baseline gap-x-4 gap-y-1 text-xs text-muted-foreground">
				<span>{t("providerDashboard.lastSuccess")} · {source.last_success_at ? new Date(source.last_success_at).toLocaleString(locale) : t("providerDashboard.never")}</span>
				{source.last_error && <Link href="/settings/provider/integrations" className="font-medium text-destructive underline">{t("providerDashboard.syncFailed")}</Link>}
			</div>}
			<div className="grid gap-4 sm:grid-cols-2">
				<Picker label={t("providerDashboard.provider")} value={slug} options={providers.map(p => ({ id: p.provider_slug, name: p.name }))}
					onChange={provider => void set({ provider, model: null, tier: null })} />
				<PrivateSettingsQuery<{ models: string[] }> key={slug} workspace={false} path={path}>{({ models }) => {
					const model = filters.model && models.includes(filters.model) ? filters.model : models[0];
					if (!model) return <div><Opportunities slug={slug} existing={models} /><p id="pricing-simulator" className="self-end text-sm text-muted-foreground">{t("providerDashboard.hub.empty")}</p></div>;
					return <>
						<Picker label={t("providerDashboard.hub.model")} value={model} options={models.map(id => ({ id }))}
							onChange={model => void set({ model, tier: null })} />
						<div className="min-w-0 sm:col-span-2">
							<PrivateSettingsQuery<HubReport> key={model} workspace={false} path={`${path}?model=${encodeURIComponent(model)}`}>{report => {
								const tier = report.tiers.find(row => row.tier === filters.tier) ?? report.tiers.find(row => row.tier === "standard") ?? report.tiers[0];
								if (!tier) return <p id="pricing-simulator">{t("providerDashboard.hub.empty")}</p>;
								return <HubDashboard offer={{ slug, model }} key={tier.tier + report.asOf} report={report} tier={tier} onTier={tier => void set({ tier })} />;
							}}</PrivateSettingsQuery>
							<Opportunities slug={slug} existing={models} />
						</div>
					</>;
				}}</PrivateSettingsQuery>
			</div>
		</>}
	</div>;
}

export function HubDashboard({ report, tier, onTier, offer }: { report: HubReport; offer?: Offer; tier: Tier; onTier: (tier: string) => void }) {
	const t = useTranslations("SettingsUI.providerDashboard.hub");
	const catalog = useTranslations("SettingsUI.providerCatalogCopy");
	const locale = useLocale();
	const number = new Intl.NumberFormat(locale, { maximumFractionDigits: 1 });
	const percent = new Intl.NumberFormat(locale, { style: "percent", maximumFractionDigits: 2 });
	const date = new Intl.DateTimeFormat(locale, { timeZone: "UTC", month: "short", day: "numeric", hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
	const publication = tier.tier === "standard" && report.experimentUnavailable ? null : report.publication;
	const metrics = [
		[t("completed"), number.format(tier.completed)],
		[t("share"), tier.share == null ? "—" : percent.format(tier.share)],
		[t("ttft"), tier.ttft == null ? "—" : number.format(tier.ttft)],
		[t("speed"), tier.speed == null ? "—" : number.format(tier.speed)],
	];
	return <div className="space-y-6">
		<div className="flex flex-wrap items-end justify-between gap-4">
			<div className="w-full sm:max-w-sm">
				<Picker label={catalog("serviceTier")} value={tier.tier} options={report.tiers.map(row => ({ id: row.tier }))} onChange={onTier}
					status={<Badge variant={tier.active ? "secondary" : "outline"}>{tier.active ? t("active") : t("paused")}</Badge>} />
			</div>
			<nav className="flex flex-wrap gap-3 text-xs font-medium text-primary"><a href="#provider-metrics">{t("benchmarks")}</a><a href="#pricing-simulator">{t("simulator")}</a>{offer && tier.tier==="standard" && <a href="#provider-experiments">{t("experiments")}</a>}</nav>
			<span className="text-xs text-muted-foreground">{t("window")} · {date.format(report.asOf)} UTC</span>
		</div>
		<dl className="grid grid-cols-2 gap-5 border-y py-5 [overflow-wrap:anywhere] lg:grid-cols-4">
			{metrics.map(([label, value]) => <div key={label}>
				<dt className="text-sm text-muted-foreground">{label}</dt>
				<dd className="mt-1 text-2xl font-semibold tracking-tight tabular-nums">{value}</dd>
			</div>)}
		</dl>
		<Traffic tier={tier} />
		<Diagnostics tier={tier} offer={offer} />
		{offer && !!report.schedules?.length && <ProviderSchedules slug={offer.slug} schedules={report.schedules} />}
		{offer && tier.rates && !publication && <p className="text-sm text-muted-foreground">{t("simulationOnly")}</p>}
		<PricingSimulator tier={tier} publication={offer && publication ? { ...offer, ...publication, schedules: report.schedules } : undefined} />
		{offer && tier.tier === "standard" && <ProviderExperiment offer={offer} initial={report.experiment} unavailable={report.experimentUnavailable} />}
	</div>;
}

function Traffic({ tier }: { tier: Tier }) {
	const t = useTranslations("SettingsUI.providerDashboard.hub");
	const locale = useLocale();
	const [span, setSpan] = useState(24);
	const [selected, setSelected] = useState<number | null>(null);
	const hours = tier.hours.slice(-span);
	const previous = tier.hours.slice(-2 * span, -span);
	const peak = Math.max(1, ...[...hours, ...previous].map(hour => hour.completed));
	const current = trafficTotals(hours);
	const before = trafficTotals(previous);
	const date = new Intl.DateTimeFormat(locale, { timeZone: "UTC", month: "short", day: "numeric", hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
	const percent = new Intl.NumberFormat(locale, { style: "percent", maximumFractionDigits: 2 });
	const index = selected ?? span - 1;
	const comparison = (i: number) => `${date.format(hours[i].start)} UTC · ${t("completed")} ${hours[i].completed.toLocaleString(locale)} · ${t("previous")} ${previous[i].completed.toLocaleString(locale)}`;
	const fields = ["completed", "eligible", "success", "unreachable", "capacity", "errors", "limited"] as const;
	return <section className="min-w-0 space-y-5 rounded-xl border p-4 sm:p-5">
		<div className="flex flex-wrap items-center justify-between gap-3">
			<h2 className="font-semibold">{t("traffic")}</h2>
			<ToggleGroup type="single" variant="outline" spacing={0} value={String(span)} aria-label={t("traffic")}
				onValueChange={value => { if (value) { setSpan(Number(value)); setSelected(null); } }}>
				{[6, 12, 24].map(n => <ToggleGroupItem key={n} value={String(n)}>{t("hours", { n })}</ToggleGroupItem>)}
			</ToggleGroup>
		</div>
		<div className="grid grid-cols-1 items-center gap-6 lg:grid-cols-2">
			<div className="min-w-0">
				<div className="flex flex-wrap gap-x-4 text-xs">
					<span><span className="me-1.5 inline-block size-2 rounded-full bg-chart-3" />{t("completed")}</span>
					<span><span className="me-1.5 inline-block size-2 rounded-full bg-muted-foreground/50" />{t("previous")}</span>
				</div>
				<div dir="ltr" className="mt-3 flex h-36 items-stretch border-b" onMouseLeave={() => setSelected(null)}>
					{hours.map(({ start, completed }, i) => <button key={start} type="button" aria-label={comparison(i)}
						onFocus={() => setSelected(i)} onMouseEnter={() => setSelected(i)} onClick={() => setSelected(i)}
						className="flex min-w-0 flex-1 items-end justify-center gap-px rounded-t hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring">
						<span className="w-1/3 rounded-t-sm bg-muted-foreground/40" style={{ height: previous[i].completed / peak * 100 + "%" }} />
						<span className="w-1/3 rounded-t-sm bg-chart-3" style={{ height: completed / peak * 100 + "%" }} />
					</button>)}
				</div>
				<div dir="ltr" className="mt-2 flex justify-between text-xs text-muted-foreground">
					<span>{date.format(hours[0].start)}</span><span>{date.format(hours[span - 1].start)} UTC</span>
				</div>
				<p className="mt-3 text-xs tabular-nums">{comparison(index)}</p>
			</div>
			<Table className="w-full text-xs tabular-nums sm:text-sm max-sm:[&_:is(th,td)]:px-1 [&_td]:whitespace-nowrap">
				<TableHeader><TableRow className="text-muted-foreground"><TableHead className="text-start font-normal">{t("hours", { n: span })}</TableHead>
					<TableHead className="text-end font-normal">{t("current")}</TableHead><TableHead className="text-end font-normal">{t("previous")}</TableHead></TableRow></TableHeader>
				<TableBody>{fields.map(key => <TableRow key={key}>
					<TableHead scope="row" className="h-auto py-2 text-start font-normal text-foreground dark:text-foreground">{t(key)}</TableHead>
					{[current, before].map((row, i) => <TableCell key={i} className="text-end last:text-muted-foreground">
						{row[key] == null ? "—" : key === "success" ? percent.format(row[key]) : row[key].toLocaleString(locale)}
					</TableCell>)}
				</TableRow>)}</TableBody>
			</Table>
		</div>
		<p className="text-xs leading-relaxed text-muted-foreground">{t("coverage")}</p>
	</section>;
}
