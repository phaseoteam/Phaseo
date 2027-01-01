import { useQuery } from "@tanstack/react-query";
import { Link } from "@/i18n/navigation";
import { useLocale, useTranslations } from "@/i18n/react";
import { Button } from "@/components/ui/button";
import { providerOptions } from "@/features/settings/account/providers/actions";
import { fakeModels, useDemo } from "./fakeProvider";

export function useOptions(slug: string, q = "") {
	const demo = useDemo();
	const query = useQuery({
		queryKey: ["provider-public-models", slug, q],
		queryFn: () => providerOptions({ data: { slug, q } }),
		enabled: !demo && Boolean(slug),
		staleTime: 60_000,
		retry: false,
	});
	return demo ? { data: fakeModels.filter((m) => m.id.includes(q)), isError: false, isLoading: false } : query;
}

export function Opportunities({
	slug,
	existing,
	onAdd,
}: {
	slug: string;
	existing: string[];
	onAdd?: (id: string) => void;
}) {
	const t = useTranslations("SettingsUI");
	const locale = useLocale();
	const options = useOptions(slug);
	const rows = options.data?.filter((m) => !existing.includes(m.id)).slice(0, 5);
	if (!rows?.length) return null;
	return (
		<section className="mt-6 rounded-xl border p-5">
			<h2 className="mb-2 font-semibold">{t("providerDashboard.hub.demand")}</h2>
			<ul className="divide-y">
				{rows.map((m) => (
					<li key={m.id} className="flex flex-wrap items-center gap-3 py-3 text-sm">
						<span className="me-auto break-all">{m.id}</span>
						<span className="tabular-nums text-muted-foreground">{m.tokens.toLocaleString(locale)}</span>
						{onAdd ? (
							<Button size="sm" variant="outline" onClick={() => onAdd(m.id)}>
								{t("providerCatalogCopy.addModel")}
							</Button>
						) : (
							<Link
								className="font-medium text-primary hover:underline"
								href={"/settings/provider/models?" + new URLSearchParams({ provider: slug, add: m.id })}
							>
								{t("providerCatalogCopy.addModel")}
							</Link>
						)}
					</li>
				))}
			</ul>
		</section>
	);
}
