import { ExternalLink, ShieldCheck } from "lucide-react";
import { useDisplayFormatters } from "@/components/providers/DisplayPreferencesProvider";
import { useTranslations } from "@/i18n/react";
import type { APIProviderHeader } from "@/lib/fetchers/api-providers/types";

export default function ProviderTrust({ header }: { header: APIProviderHeader }) {
	const t = useTranslations("Catalogue.providers");
	const { calendarDate } = useDisplayFormatters();
	const claims = header.claims ?? [];
	const keys = ["website", "documentation", "statusPage", "privacyPolicy", "termsOfService", "trainingSource", "retentionSource", "residencySource"] as const;
	const links = keys.filter(key => header.links?.[key]);
	if (!links.length && !claims.length && !header.coming_soon && !header.formats?.length) return null;

	return <section className="mt-5 space-y-3 text-sm">
		<div className="flex flex-wrap items-center gap-x-5 gap-y-2">
			{header.coming_soon && <span className="rounded-md border px-2 py-1 text-xs">{t("comingSoon")}</span>}
			{links.map(key => <a key={key} className="inline-flex items-center gap-1 underline-offset-4 hover:underline"
				href={header.links?.[key] ?? undefined} target="_blank" rel="noopener noreferrer">
				{t(key === "website" ? "websiteLabel" : key)}<ExternalLink className="size-3" />
			</a>)}
		</div>
		{Boolean(header.formats?.length) && <details className="text-xs text-muted-foreground">
			<summary className="cursor-pointer">{t("formats")} ({header.formats?.length})</summary>
			<div className="mt-2 flex flex-wrap gap-2">{header.formats?.map(format => <code key={format} className="break-all rounded bg-muted px-2 py-1">{format}</code>)}</div>
		</details>}
		{claims.length > 0 && <details className="rounded-xl border bg-card">
			<summary className="cursor-pointer px-4 py-3 font-medium">
				<ShieldCheck className="mx-2 inline size-4" />{t("trust")} · {t("statements")} ({claims.length})
			</summary>
			<div className="divide-y border-t px-4">
				{claims.map(claim => <div key={[claim.kind, claim.name, claim.source].join(":")} className="flex flex-wrap items-start justify-between gap-2 py-3">
					<div className="min-w-0 flex-1 basis-64">
						<strong>{claim.name}</strong> · {t(claim.kind)}
						<p className="mt-1 text-xs text-muted-foreground">{claim.scope}</p>
					</div>
					<a className="inline-flex items-center gap-1 text-xs underline underline-offset-4" href={claim.source} target="_blank" rel="noopener noreferrer">
						{t("providerSource")} · {calendarDate(claim.checked_at)}<ExternalLink className="size-3" />
					</a>
				</div>)}
			</div>
		</details>}
	</section>;
}
