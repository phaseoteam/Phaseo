import { Server } from "lucide-react";
import Image from "@/components/image";
import { useDisplayFormatters } from "@/components/providers/DisplayPreferencesProvider";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { ScrollArea } from "@/components/ui/scroll-area";
import { useLocale, useTranslations } from "@/i18n/react";
import { normaliseCountryCode } from "@/lib/countryCodes";
import type { ProviderInfrastructure as Profile } from "@/lib/fetchers/api-providers/types";

import { directoryPrivacy, trainingLabels, retentionLabels, verificationLabels } from "./directoryPrivacy";

type Props = { provider: Profile };

export function verificationLabel(p: Profile, t: ReturnType<typeof useTranslations>) {
	const labels = p.privacy_evidence?.map(item => t(verificationLabels[item.verification]));
	return labels?.length ? [...new Set(labels)].join(" · ") : t("unverifiedPolicy");
}

export function trainingLabel(p: Profile) {
	const key = directoryPrivacy(p).training;
	return key === "unknown" ? null : trainingLabels[key];
}

export function retentionLabel(p: Profile, t: ReturnType<typeof useTranslations>) {
	const { retention, days } = directoryPrivacy(p);
	return retention === "limited" && days ? t("retentionDays", { days }) : t(retentionLabels[retention]);
}

export function hasInfrastructure(p: Profile) {
	return Boolean(p.reported_datacenters || p.default_execution_regions?.length || p.default_data_regions?.length ||
		p.data_retention_days != null || p.privacy_evidence?.length || trainingLabel(p) || directoryPrivacy(p).retention !== "unknown" || p.zero_data_retention === true);
}

function Flag({ code }: { code: string }) {
	return <Image src={`/flags/${code.toLowerCase()}.svg`} alt="" width={16} height={12} className="h-3 w-4 object-contain" />;
}

export function ProviderInfrastructure({ provider, compact = false }: Props & { compact?: boolean }) {
	const t = useTranslations("Catalogue.providers");
	const locale = useLocale();
	const { calendarDate } = useDisplayFormatters();
	if (!hasInfrastructure(provider)) return null;
	const report = provider.reported_datacenters;
	const names = new Intl.DisplayNames([locale], { type: "region" });
	const training = trainingLabel(provider);
	const { retention, days } = directoryPrivacy(provider);
	const showRetention = retention !== "unknown" || provider.privacy_evidence?.length;
	const duration = days === 0 && retention === "zero" ? t("retentionDays", { days: 0 }) : retentionLabel(provider, t);
	const region = (code: string) => {
		if (code.toLowerCase() === "global") return t("regionGlobal");
		if (/^[a-z]{2}$/i.test(code)) return names.of(code.toUpperCase()) ?? code;
		return code;
	};
	const rows = [
		[t("execution"), provider.default_execution_regions?.map(region).join(", ")],
		[t("residencySource"), provider.default_data_regions?.map(region).join(", ")],
		[t("retention"), showRetention ? duration : null],
		[t("zeroRetention"), provider.zero_data_retention == null ? null : t(provider.zero_data_retention ? "yes" : "notGuaranteed")],
		[t("trainingSource"), training || provider.privacy_evidence?.length ? t(training ?? "unknown") : null],
	].filter(([, value]) => Boolean(value));
	return (
		<section id={compact ? undefined : "infrastructure"} className={compact ? "space-y-3 text-sm" : "mt-10 scroll-mt-28 space-y-4 border-t pt-5 text-sm"}>
			<h2 className="flex items-center gap-2 font-semibold"><Server aria-hidden className="size-4" />{t("infrastructure")}</h2>
			{rows.length > 0 && <dl className={compact ? "space-y-2" : "grid grid-cols-2 gap-4 lg:grid-cols-3"}>
				{rows.map(([label, value]) => (
					<div key={label} className="min-w-0 wrap-anywhere">
						<dt className="text-xs text-muted-foreground">{label}</dt>
						<dd>{value}</dd>
					</div>
				))}
			</dl>}
			{provider.privacy_evidence?.map((item, index) => (
				<div key={index} className="space-y-1 border-t pt-3 text-sm">
					<p className="font-medium">{t(verificationLabels[item.verification])}</p>
					<p>{item.scope}</p>
					{!item.summary && <p className="text-muted-foreground">
						{[item.training && t(trainingLabel({ prompt_training_policy: item.training }) ?? "unknown"),
							item.retention && (item.days ? t("retentionDays", { days: item.days }) : t(retentionLabels[item.retention as keyof typeof retentionLabels] ?? "unknown"))]
							.filter(Boolean).join(" · ")}
					</p>}
					<a href={item.source} target="_blank" rel="noopener noreferrer" className="text-xs underline underline-offset-4">
						{t("reportChecked", { date: calendarDate(item.checked_at) })}
					</a>
				</div>
			))}
			{report && (
				<div className="space-y-2 border-t pt-3">
					<h3 className="font-medium">{t("reportedCentres")}</h3>
					<ul className="flex flex-wrap gap-x-4 gap-y-1.5">
						{report.countries.map(code => (
							<li key={code} className="flex items-center gap-1.5">
								<Flag code={code} />
								{report.country_sources ? (
									<a className="underline underline-offset-4" href={report.country_sources[code] ?? report.source} target="_blank" rel="noopener noreferrer">
										{region(code)}
									</a>
								) : region(code)}
							</li>
						))}
					</ul>
					<p>{report.scope}</p>
					<p className="text-xs text-muted-foreground">{t("reportedNote")}</p>
					<a className="inline-block text-xs underline underline-offset-4" href={report.source} target="_blank" rel="noopener noreferrer">
						{t("reportChecked", { date: calendarDate(report.checked_at) })}
					</a>
				</div>
			)}
		</section>
	);
}

export function ProviderLocations({ provider }: Props) {
	const t = useTranslations("Catalogue.providers");
	const reported = provider.reported_datacenters?.countries;
	const regions = provider.default_execution_regions ?? [];
	const countries = reported ?? (regions.every(code => normaliseCountryCode(code)) ? regions : []);
	if (!countries.length && !regions.length && !provider.privacy_evidence?.length) return null;
	const label = !regions.length && !countries.length ? t("policyVerification") : reported ? t("reportedCentres") : t("execution");
	const description = [label, (reported ?? regions).join(", ")].filter(Boolean).join(" · ");
	return (
		<Popover>
			<PopoverTrigger asChild>
				<button type="button" title={description} aria-label={description} className="inline-flex max-w-full items-center gap-1 rounded py-0.5 text-[11px] text-muted-foreground hover:text-foreground">
					<Server aria-hidden className="size-3.5 shrink-0" />
					{countries.length ? <>
						{countries.slice(0, 3).map(code => <Flag key={code} code={code} />)}
						{countries.length > 3 && <span>+{countries.length - 3}</span>}
					</> : <span className="truncate">{!regions.length ? label : regions.map(code => code.toLowerCase() === "global" ? t("regionGlobal") : code.toUpperCase()).join(", ")}</span>}
				</button>
			</PopoverTrigger>
			<PopoverContent aria-label={label} className="w-96 max-w-[calc(100vw-2rem)] p-0">
				<ScrollArea wrapContent viewportClassName="max-h-[min(70vh,var(--available-height,70vh))] overscroll-contain">
					<div className="p-4"><ProviderInfrastructure provider={provider} compact /></div>
				</ScrollArea>
			</PopoverContent>
		</Popover>
	);
}
