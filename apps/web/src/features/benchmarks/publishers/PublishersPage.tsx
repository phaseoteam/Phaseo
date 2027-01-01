import { useSuspenseQuery } from "@tanstack/react-query";
import { Link } from "@/i18n/navigation";
import { useLocale, useTranslations } from "@/i18n/react";
import { getLocale, getTranslations } from "@/i18n/server";
import { JsonLdScript } from "@/components/seo/JsonLdScript";
import { PublisherLogo } from "@/components/(data)/benchmark/PublisherLogo";
import { relativeAge } from "@/components/(data)/benchmarks/BenchmarksDirectory";
import { buildLocalizedPageMetadata } from "@/lib/auth/localized-metadata";
import { absoluteUrl } from "@/lib/seo";
import type { PageMetadata } from "@/lib/seo/metadataTypes";
import { publishersQuery } from "./page.functions";

export async function getPublishersMetadata(): Promise<PageMetadata> {
	const locale = await getLocale();
	const t = await getTranslations("Catalogue.benchmarks.publisherPage");
	return buildLocalizedPageMetadata({
		locale: locale as never,
		pathname: "/benchmarks/publishers",
		title: t("indexMetadataTitle"),
		description: t("indexDescription"),
		keywords: ["AI benchmark publishers", "AI leaderboards", "LLM benchmarks", "Phaseo"],
	});
}

/** Every organisation whose benchmarks Phaseo tracks, with its board count, linking to its page. */
export default function PublishersPage() {
	const t = useTranslations("Catalogue.benchmarks.publisherPage");
	const tBench = useTranslations("Catalogue.benchmarks");
	const categoryT = useTranslations("Catalogue.benchmarks.categories");
	const tNav = useTranslations("Common.nav");
	const locale = useLocale();
	const number = new Intl.NumberFormat(locale);
	const { data: publishers } = useSuspenseQuery(publishersQuery());
	const structuredData = {
		"@context": "https://schema.org",
		"@type": "CollectionPage",
		name: t("indexMetadataTitle"),
		description: t("indexDescription"),
		url: absoluteUrl("/benchmarks/publishers"),
		mainEntity: {
			"@type": "ItemList",
			numberOfItems: publishers.length,
			itemListElement: publishers.map((item, index) => ({ "@type": "ListItem", position: index + 1, name: item.publisher, url: absoluteUrl(item.href) })),
		},
	};
	const breadcrumb = {
		"@context": "https://schema.org",
		"@type": "BreadcrumbList",
		itemListElement: [
			{ "@type": "ListItem", position: 1, name: tNav("home"), item: absoluteUrl("/") },
			{ "@type": "ListItem", position: 2, name: tBench("title"), item: absoluteUrl("/benchmarks") },
			{ "@type": "ListItem", position: 3, name: t("indexTitle"), item: absoluteUrl("/benchmarks/publishers") },
		],
	};
	return (
		<>
			<JsonLdScript id="benchmark-publishers-schema" data={structuredData} />
			<JsonLdScript id="benchmark-publishers-breadcrumb-schema" data={breadcrumb} />
			<div className="container mx-auto space-y-8 px-4 py-6 md:py-8">
				<header className="space-y-3">
					<nav aria-label={t("breadcrumb")} className="text-xs text-muted-foreground">
						<Link href="/benchmarks" className="hover:text-foreground hover:underline">{tBench("title")}</Link>
					</nav>
					<h1 className="text-3xl font-semibold tracking-tight">{t("indexTitle")}</h1>
					<p className="max-w-2xl text-sm text-muted-foreground">{t("indexDescription")}</p>
				</header>
				<div>
					<div className="hidden grid-cols-[minmax(0,1fr)_7rem_7rem_7rem] gap-4 border-b pb-2 text-xs text-muted-foreground sm:grid">
						<span>{t("publisher")}</span>
						<span className="text-right">{t("benchmarks")}</span>
						<span className="text-right">{t("largestBoard")}</span>
						<span className="text-right">{t("updated")}</span>
					</div>
					<ul>
						{publishers.map((item) => (
							<li key={item.publisher}>
								<Link href={item.href} className="group grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-4 gap-y-0.5 border-b py-3 sm:grid-cols-[minmax(0,1fr)_7rem_7rem_7rem]">
									<span className="flex min-w-0 items-center gap-3">
										<PublisherLogo publisher={item.publisher} size="md" />
										<span className="min-w-0">
											<span className="block truncate text-sm font-medium group-hover:underline">{item.publisher}</span>
											<span className="block truncate text-xs text-muted-foreground">{item.categories.slice(0, 3).map((category) => categoryT(category)).join(", ")}</span>
										</span>
									</span>
									<span className="text-right text-sm tabular-nums">{number.format(item.boards)}<span className="sr-only"> {t("benchmarks")}</span></span>
									<span className="hidden text-right text-sm tabular-nums sm:block">{number.format(item.models)}</span>
									<span className="hidden text-right text-xs text-muted-foreground sm:block">{relativeAge(item.updatedAt ?? undefined, locale) ?? "—"}</span>
								</Link>
							</li>
						))}
					</ul>
				</div>
			</div>
		</>
	);
}
