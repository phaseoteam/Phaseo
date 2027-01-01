import { Empty, EmptyDescription, EmptyHeader, EmptyTitle, EmptyContent, EmptyMedia } from "@/components/ui/empty";
import { ReactNode } from "react";
import { useLocale, useTranslations } from "@/i18n/react";
import { useSuspenseQuery } from "@tanstack/react-query";
import Image from "@/components/image";
import Link from "@/components/link";
import { List, MapPin, PanelsTopLeft } from "lucide-react";

import { organisationHeaderQuery } from "./OrganisationDetailShell.queries";
import { notFound } from "@/lib/navigation";
import { Logo } from "@/components/Logo";
import EntityStickyHeader from "@/components/(data)/EntityStickyHeader";
import ModelPageToc, { type ModelPageTocItem } from "@/components/(data)/model/ModelPageToc";
import { Button } from "@/components/ui/button";
import OrganisationEditButton from "./edit/OrganisationEditButton";
import { formatLocation } from "@/lib/locations";

interface OrganisationDetailShellProps {
	organisationId: string;
	children: ReactNode;
	tocItems?: ModelPageTocItem[];
	tab?: "overview" | "models";
}

export default function OrganisationDetailShell({
	organisationId,
	children,
	tocItems = [],
	tab = "overview",
}: OrganisationDetailShellProps) {
	const locale = useLocale();
	const t = useTranslations("Catalogue.organisations");
	const { data: header } = useSuspenseQuery(organisationHeaderQuery(organisationId));

	if (!header) {
		notFound();
		return (
			<div className="flex min-h-screen flex-col">
				<div className="container mx-auto px-4 py-8">
					<Empty className="rounded-xl border border-dashed border-border/80 p-8">
						<EmptyHeader>
							<EmptyMedia variant="icon">
								<span className="text-xl">🏢</span>
							</EmptyMedia>
							<EmptyTitle>{t("unknownLabTitle")}</EmptyTitle>
							<EmptyDescription>{t("unknownLabDescription")}</EmptyDescription>
						</EmptyHeader>
						<EmptyContent>
							<a
								href="https://github.com/phaseoteam/Phaseo/issues/new?template=data-request.yml"
								target="_blank"
								rel="noopener noreferrer"
								className="inline-flex items-center gap-2 rounded-md border px-3 py-1.5 text-sm font-medium transition-colors hover:bg-accent hover:text-accent-foreground"
							>
								{t("requestMissingData")}
								<Image
									src="/social/github_light.svg"
									alt={t("githubLogoAlt")}
									width={16}
									height={16}
									className="inline dark:hidden"
								/>
								<Image
									src="/social/github_dark.svg"
									alt={t("githubLogoAlt")}
									width={16}
									height={16}
									className="hidden dark:inline"
								/>
							</a>
						</EmptyContent>
					</Empty>
				</div>
			</div>
		);
	}

	const countryCode = header.country_code;
	const location = formatLocation(countryCode, header.subdivision_code, locale);

	return (
		<div className="flex flex-col">
			<EntityStickyHeader kind="organisation" id={organisationId} name={header.name} observeId="organisation-detail-primary-header" baseHref={`/organisations/${organisationId}`} />
			<div className="container mx-auto px-4 py-6 md:py-8">
				<div id="organisation-detail-primary-header" className="mb-6 flex w-full flex-col gap-4 sm:flex-row sm:items-start sm:justify-between">
					<div className="flex min-w-0 items-center gap-4">
						<div className="relative flex size-14 shrink-0 items-center justify-center rounded-md border border-border/70 bg-card/40">
								<div className="relative size-10">
									<Logo
										id={header.organisation_id}
										alt={header.name}
										className="object-contain"
										fill
									/>
								</div>
							</div>
						<div className="min-w-0">
							<h1 className="truncate text-3xl font-bold tracking-tight">
								{header.name}
							</h1>
							{location ? countryCode ? (
								<Link href={`/countries/${countryCode.toLowerCase()}`} className="mt-1.5 inline-flex items-center gap-1.5 text-sm text-muted-foreground hover:text-foreground hover:underline hover:underline-offset-4">
									<MapPin className="size-3.5" />
									{location}
								</Link>
							) : (
								<span className="mt-1.5 inline-flex items-center gap-1.5 text-sm text-muted-foreground">
									<MapPin className="size-3.5" />
									{location}
								</span>
							) : null}
						</div>
					</div>
					<div className="flex w-full gap-2 sm:w-auto sm:flex-col">
						{tab === "models" ? <Button asChild variant="outline" size="sm" className="flex-1 rounded-lg sm:flex-none"><Link href={`/organisations/${organisationId}`}><PanelsTopLeft className="size-4" />{t("overviewTab")}</Link></Button> : <Button asChild variant="outline" size="sm" className="flex-1 rounded-lg sm:flex-none"><Link href={`/organisations/${organisationId}/models`}><List className="size-4" />{t("modelsTab")}</Link></Button>}
						<OrganisationEditButton organisationId={organisationId} />
					</div>
				</div>
				<div className="mt-6 min-h-full">{tocItems.length ? <div className="flex flex-col gap-6 lg:flex-row lg:items-start"><ModelPageToc items={tocItems} className="lg:h-full lg:w-40 lg:shrink-0 xl:w-44" /><div className="min-w-0 flex-1">{children}</div></div> : children}</div>
			</div>
		</div>
	);
}
