import { ExternalLink, Link2, ShieldCheck } from "lucide-react";
import { useDisplayFormatters } from "@/components/providers/DisplayPreferencesProvider";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { useTranslations } from "@/i18n/react";
import type { APIProviderHeader } from "@/lib/fetchers/api-providers/types";

const resources = ["website", "documentation", "statusPage", "privacyPolicy", "termsOfService"] as const;
const policies = ["trainingSource", "retentionSource", "residencySource"] as const;

type Profile = Pick<APIProviderHeader, "claims" | "links" | "formats" | "api_provider_name" | "coming_soon">;

export function trustSections(profile: Profile) {
	return {
		hasLinks: resources.some(key => profile.links?.[key]),
		hasTrust: Boolean(profile.claims?.length || policies.some(key => profile.links?.[key])),
	};
}

export function ProviderPreview({ provider }: { provider: Profile }) {
	const t = useTranslations("Catalogue.providers");
	const sections = useTranslations("Catalogue.models.detail.sections");
	const { hasLinks, hasTrust } = trustSections(provider);
	if (!hasLinks && !hasTrust) return null;
	const claims = provider.claims ?? [];
	const Icon = hasTrust ? ShieldCheck : Link2;
	return (
		<Popover>
			<PopoverTrigger asChild>
				<button type="button" className="inline-flex max-w-full items-center gap-1.5 self-start text-xs text-muted-foreground hover:text-foreground hover:underline">
					<Icon aria-hidden className="size-3.5 shrink-0" />
					<span className="truncate">{claims[0]?.name ?? (hasTrust ? t("trust") : sections("links"))}</span>
					{claims.length > 1 && <span>+{claims.length - 1}</span>}
					{hasLinks && hasTrust && (
						<span className="inline-flex shrink-0 items-center gap-1 border-l pl-1.5">
							<Link2 aria-hidden className="size-3.5" />{sections("links")}
						</span>
					)}
				</button>
			</PopoverTrigger>
			<PopoverContent aria-label={provider.api_provider_name} className="max-h-[min(70vh,var(--available-height,70vh))] w-96 max-w-[calc(100vw-2rem)] overflow-y-auto">
				<p className="font-semibold">{provider.api_provider_name}</p>
				<ProviderTrust header={provider} compact />
			</PopoverContent>
		</Popover>
	);
}

export default function ProviderTrust({ header, compact = false }: { header: Profile; compact?: boolean }) {
	const t = useTranslations("Catalogue.providers");
	const sections = useTranslations("Catalogue.models.detail.sections");
	const { calendarDate } = useDisplayFormatters();
	const claims = header.claims ?? [];
	const formats = header.formats ?? [];

	function renderLink(key: typeof resources[number] | typeof policies[number]) {
		const href = header.links?.[key];
		if (!href) return null;
		return (
			<a key={key} href={href} target="_blank" rel="noopener noreferrer"
				className="flex items-center justify-between gap-2 py-1.5 text-muted-foreground hover:text-foreground hover:underline hover:underline-offset-4">
				{t(key === "website" ? "websiteLabel" : key)}
				<ExternalLink aria-hidden className="size-3.5 shrink-0" />
			</a>
		);
	}

	const links = resources.map(renderLink).filter(Boolean);
	const policyLinks = policies.map(renderLink).filter(Boolean);
	const hasTrust = claims.length > 0 || policyLinks.length > 0;
	if (!links.length && !hasTrust && !formats.length) return null;

	return (
		<div className={compact ? "divide-y text-sm" : "mt-10 divide-y border-t text-sm"}>
			{links.length > 0 && (
				<section id={compact ? undefined : "links"} className="scroll-mt-28 py-5">
					<h2 className="mb-2 flex items-center gap-2 font-semibold">
						<Link2 aria-hidden className="size-4 shrink-0" />{sections("links")}
					</h2>
					<div className="flex flex-wrap gap-x-5">{links}</div>
				</section>
			)}
			{hasTrust && (
				<section id={compact ? undefined : "security"} className="scroll-mt-28 space-y-3 py-5">
					<h2 className="flex items-center gap-2 font-semibold">
						<ShieldCheck aria-hidden className="size-4 shrink-0" />{t("trust")}
					</h2>
					{claims.length > 0 && (
						<ul className="divide-y" aria-label={t("statements")}>
							{claims.map(claim => (
								<li key={[claim.kind, claim.name, claim.source, claim.scope].join(":")}
									className="flex flex-wrap items-center justify-between gap-2 py-3 wrap-anywhere">
									<div className="min-w-0 flex-auto basis-80">
										<p className="font-medium">{claim.name} · {t(claim.kind)}</p>
										<p className="text-muted-foreground">{claim.scope}</p>
									</div>
									<a href={claim.source} target="_blank" rel="noopener noreferrer"
										className="inline-flex items-center gap-1 text-xs underline underline-offset-4">
										{t("providerSource")} · {calendarDate(claim.checked_at)}
										<ExternalLink aria-hidden className="size-3 shrink-0" />
									</a>
								</li>
							))}
						</ul>
					)}
					{policyLinks.length > 0 && <div className="flex flex-wrap gap-x-5">{policyLinks}</div>}
				</section>
			)}
			{formats.length > 0 && (
				<details className="py-4 text-xs text-muted-foreground">
					<summary className="cursor-pointer">{t("formats")} ({formats.length})</summary>
					<div className="mt-2 flex flex-wrap gap-2">
						{formats.map(format => <code key={format} className="break-all rounded bg-muted px-2 py-1">{format}</code>)}
					</div>
				</details>
			)}
		</div>
	);
}
