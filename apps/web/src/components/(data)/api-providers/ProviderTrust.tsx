import { ExternalLink, Link2, ShieldCheck } from "lucide-react";
import { useDisplayFormatters } from "@/components/providers/DisplayPreferencesProvider";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { useTranslations } from "@/i18n/react";
import type { APIProviderHeader } from "@/lib/fetchers/api-providers/types";

const resources = ["website", "documentation", "statusPage", "privacyPolicy", "termsOfService"] as const;
const policies = ["trainingSource", "retentionSource", "residencySource"] as const;

export default function ProviderTrust({ header }: { header: APIProviderHeader }) {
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
		<aside className="min-w-0 divide-y rounded-xl border bg-card px-4 text-sm lg:order-last lg:w-60 lg:shrink-0 xl:w-72">
			{links.length > 0 && (
				<section className="py-4">
					<h2 className="mb-2 flex items-center gap-2 font-semibold">
						<Link2 aria-hidden className="size-4 shrink-0" />{sections("links")}
					</h2>
					{links}
				</section>
			)}
			{hasTrust && (
				<section className="space-y-3 py-4">
					<h2 className="flex items-center gap-2 font-semibold">
						<ShieldCheck aria-hidden className="size-4 shrink-0" />{t("trust")}
					</h2>
					{claims.length > 0 && (
						<div className="flex flex-wrap gap-1.5" role="group" aria-label={t("statements")}>
							{claims.map(claim => (
								<Popover key={[claim.kind, claim.name, claim.source, claim.scope].join(":")}>
									<PopoverTrigger asChild>
										<button type="button" className="max-w-full rounded-md border bg-muted/40 px-2 py-1 text-left text-xs font-medium wrap-anywhere hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring aria-expanded:bg-muted">
											{claim.name}
										</button>
									</PopoverTrigger>
									<PopoverContent aria-label={claim.name} className="w-72 max-w-[calc(100vw-2rem)] gap-2 text-sm wrap-anywhere">
										<p className="font-medium">{claim.name} &middot; {t(claim.kind)}</p>
										<p className="text-muted-foreground">{claim.scope}</p>
										<a href={claim.source} target="_blank" rel="noopener noreferrer"
											className="inline-flex items-center gap-1 text-xs underline underline-offset-4">
											{t("providerSource")} &middot; {calendarDate(claim.checked_at)}
											<ExternalLink aria-hidden className="size-3 shrink-0" />
										</a>
									</PopoverContent>
								</Popover>
							))}
						</div>
					)}
					{policyLinks.length > 0 && <div>{policyLinks}</div>}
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
		</aside>
	);
}
