import { Empty, EmptyDescription, EmptyHeader, EmptyTitle, EmptyContent } from "@/components/ui/empty";
import { useTranslations, useLocale } from "@/i18n/react";
import { Link } from "@/i18n/navigation";
import Image from "@/components/image";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { buildMetadata } from "@/lib/seo";
import type { PageMetadata } from "@/lib/seo/metadataTypes";
import type { RouteMetadataInput } from "@/lib/start/metadata";
import { getTranslations } from "@/i18n/server";
import type { PublicLocale } from "@/i18n/routing";

export async function getWorksWithMetadata({ params }: RouteMetadataInput): Promise<PageMetadata> {
	const { locale } = params as { locale: PublicLocale };
	const t = await getTranslations({ locale, namespace: "Content.worksWith" });
	return buildMetadata({ title: t("title"), description: t("description"), path: "/works-with", keywords: ["Phaseo integrations", "AI gateway apps", "Phaseo community"] });
}

type WorksWithApp = {
	name: string;
	description: string;
	url: string;
	docs?: string;
	tags: Array<"chat" | "coding" | "productivity" | "creative" | "research" | "other">;
	open_source?: string;
	date_added: string;
	logo?: string;
};

// No listed apps yet; add entries here.
const apps: WorksWithApp[] = [];

const sortedApps = apps.slice().sort((a, b) => {
	return b.date_added.localeCompare(a.date_added);
});

function LogoFallback({ name }: { name: string }) {
	const initials = name
		.split(/[\s-]+/)
		.filter(Boolean)
		.map((part) => part[0])
		.slice(0, 2)
		.join("")
		.toUpperCase();
	return (
		<div className="flex h-12 w-12 items-center justify-center rounded-lg bg-zinc-100 text-sm font-semibold text-zinc-700">
			{initials || "AI"}
		</div>
	);
}

export function WorksWithPage() {
	const locale = useLocale() as PublicLocale;
	const t = useTranslations("Content.worksWith");
	const formatDate = (date: string) => new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeZone: "UTC" }).format(new Date(`${date}T12:00:00.000Z`));
	const tagLabels: Record<WorksWithApp["tags"][number], string> = {
		chat: t("tags.chat"), coding: t("tags.coding"), productivity: t("tags.productivity"), creative: t("tags.creative"), research: t("tags.research"), other: t("tags.other"),
	};
	return (
		<section className="container mx-auto flex flex-1 flex-col gap-10 px-4 py-10 sm:px-6 lg:px-8">
			<div className="space-y-4">
				<div className="flex flex-wrap items-center gap-3">
					<h1 className="text-3xl font-semibold tracking-tight text-zinc-950 dark:text-zinc-50">
						{t("title")}
					</h1>
					<Badge variant="outline">{t("community")}</Badge>
				</div>
				<p className="max-w-3xl text-base text-zinc-600 dark:text-zinc-300">
					{t("intro")}
				</p>
				<div className="flex flex-wrap items-center gap-3">
					<Button asChild>
						<Link href="#contributing">{t("submitApp")}</Link>
					</Button>
					<Button variant="outline" asChild>
						<Link href="/contribute">{t("contribute")}</Link>
					</Button>
				</div>
			</div>

			{sortedApps.length === 0 ? (
				<Empty className="rounded-xl border border-dashed border-border/80 p-8">
					<EmptyHeader>
						<EmptyTitle>{t("emptyTitle")}</EmptyTitle>
						<EmptyDescription>
							{t("emptyDescription")}
						</EmptyDescription>
					</EmptyHeader>
					<EmptyContent>
						<Button asChild>
							<Link href="#contributing">{t("addApp")}</Link>
						</Button>
					</EmptyContent>
				</Empty>
			) : (
				<div className="grid gap-6 md:grid-cols-2 xl:grid-cols-3">
					{sortedApps.map((app) => (
						<Card key={`${app.name}-${app.url}`} className="flex h-full flex-col">
							<CardHeader className="space-y-3">
								<div className="flex items-center gap-3">
									{app.logo ? (
										<div className="relative h-12 w-12 overflow-hidden rounded-lg border border-zinc-200 bg-white">
											<Image
												src={app.logo}
												alt={t("appLogoAlt", { app: app.name })}
												fill
												className="object-contain p-1"
												sizes="48px"
											/>
										</div>
									) : (
										<LogoFallback name={app.name} />
									)}
									<div>
										<CardTitle className="text-lg">{app.name}</CardTitle>
										<CardDescription className="text-xs">
											{t("added", { date: formatDate(app.date_added) })}
										</CardDescription>
									</div>
								</div>
								<CardDescription className="text-sm text-zinc-600 dark:text-zinc-300">
									{app.description}
								</CardDescription>
							</CardHeader>
							<CardContent className="mt-auto space-y-4">
								<div className="flex flex-wrap gap-2">
									{app.tags.map((tag) => (
										<Badge key={tag} variant="secondary">
											{tagLabels[tag]}
										</Badge>
									))}
								</div>
								<div className="flex flex-wrap gap-2">
									<Button size="sm" asChild>
										<Link href={app.url} target="_blank" rel="noreferrer">
										{t("visitSite")}
										</Link>
									</Button>
									{app.docs ? (
										<Button size="sm" variant="outline" asChild>
											<Link href={app.docs} target="_blank" rel="noreferrer">
														{t("setupDocs")}
											</Link>
										</Button>
									) : null}
									{app.open_source ? (
										<Button size="sm" variant="ghost" asChild>
											<Link href={app.open_source} target="_blank" rel="noreferrer">
														{t("openSource")}
											</Link>
										</Button>
									) : null}
								</div>
							</CardContent>
						</Card>
					))}
				</div>
			)}

			<Card id="contributing" className="border-zinc-200/80 dark:border-zinc-800">
				<CardHeader>
					<CardTitle>{t("contributing")}</CardTitle>
					<CardDescription>
						{t("contributingDescription")}
					</CardDescription>
				</CardHeader>
				<CardContent className="space-y-6 text-sm text-zinc-700 dark:text-zinc-300">
					<div className="space-y-3">
						<h3 className="text-base font-semibold text-foreground">{t("requirements")}</h3>
						<ul className="list-disc space-y-1 pl-5">
							<li>{t("requirementModelAccess")}</li>
							<li>{t("requirementBringOwnKey")}</li>
							<li>{t("requirementPublicAccess")}</li>
							<li>{t("requirementLogo")}</li>
						</ul>
					</div>

					<div className="space-y-3">
						<h3 className="text-base font-semibold text-foreground">{t("howToSubmit")}</h3>
						<ol className="list-decimal space-y-2 pl-5">
							<li><a href="https://github.com/phaseoteam/Phaseo/issues/new?template=data-request.yml" target="_blank" rel="noopener noreferrer" className="underline underline-offset-4">{t("openDataRequest")}</a> {t("forYourApp")}</li>
							<li>{t("includeAppDetails")}</li>
							<li>{t("includeCategories")}</li>
							<li>{t("trackPublication")}</li>
						</ol>
					</div>

					<div className="space-y-2">
						<h3 className="text-base font-semibold text-foreground">{t("validTags")}</h3>
						<div className="flex flex-wrap gap-2">
							{Object.entries(tagLabels).map(([tag, label]) => (
								<Badge key={tag} variant="outline">
									{label}
								</Badge>
							))}
						</div>
					</div>

					<div className="space-y-2">
						<h3 className="text-base font-semibold text-foreground">{t("questions")}</h3>
						<p>
							{t("questionHelp")}
						</p>
					</div>
				</CardContent>
			</Card>
		</section>
	);
}
