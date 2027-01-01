import { Empty, EmptyDescription, EmptyHeader, EmptyTitle, EmptyContent } from "@/components/ui/empty";
import { useTranslations } from "@/i18n/react";
import { ReactNode } from "react";
import Image from "@/components/image";
import { Trophy } from "lucide-react";
import { ArtificialAnalysisLogo } from "@/components/ArtificialAnalysisLogo";
import { isArtificialAnalysisBenchmark } from "@/lib/benchmarks/artificialAnalysis";
import { isEpochCapabilitiesIndex } from "@/lib/benchmarks/epoch";
import type { BenchmarkPage } from "@/lib/fetchers/benchmarks/types";
import EntityStickyHeader from "@/components/(data)/EntityStickyHeader";
import ModelPageToc, { type ModelPageTocItem } from "@/components/(data)/model/ModelPageToc";
import BenchmarkEditButton from "./edit/BenchmarkEditButton";
import { Link } from "@/i18n/navigation";
import { publisherHref } from "@/lib/benchmarks/publishers";
import { PublisherLogo } from "@/components/(data)/benchmark/PublisherLogo";

interface BenchmarkDetailShellProps {
	benchmark: BenchmarkPage;
	children: ReactNode;
	tocItems?: ModelPageTocItem[];
}

export default function BenchmarkDetailShell({
	benchmark,
	children,
	tocItems = [],
}: BenchmarkDetailShellProps) {
	const t = useTranslations("Catalogue.benchmarks");
	const tChart = useTranslations("Common.ui.benchmarkChartCopy");
	if (!benchmark) {
		return (
			<div className="flex min-h-screen flex-col">
				<div className="container mx-auto px-4 py-8">
					<Empty className="rounded-xl border border-dashed border-border/80 p-8">
						<EmptyHeader>
							<EmptyTitle>{t("unknownBenchmarkTitle")}</EmptyTitle>
							<EmptyDescription>{t("unknownBenchmarkDescription")}</EmptyDescription>
						</EmptyHeader>
						<EmptyContent>
							<a
								href="https://github.com/phaseoteam/Phaseo"
								target="_blank"
								rel="noopener noreferrer"
								className="inline-flex items-center gap-2 rounded-md border px-3 py-1.5 text-sm font-medium transition-colors hover:bg-accent hover:text-accent-foreground"
							>
								{t("contributeGitHub")}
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
	const artificialAnalysis = isArtificialAnalysisBenchmark(benchmark.id);
	const epochCapabilitiesIndex = isEpochCapabilitiesIndex(benchmark.id);
	const displayName = artificialAnalysis ? "Artificial Analysis" : epochCapabilitiesIndex ? "Epoch AI" : benchmark.name ?? benchmark.id;
	const primarySource = benchmark.sources?.find((source) => source.id === benchmark.source_id) ?? benchmark.sources?.[0];
	const publisher = primarySource ? primarySource.publisher ?? primarySource.name : null;

	if (artificialAnalysis) return <div className="flex min-w-0 flex-col"><div className="flex h-14 items-center justify-between gap-4 px-4 lg:px-6"><div className="flex items-center gap-2.5"><ArtificialAnalysisLogo size={22} /><h1 className="text-sm font-semibold tracking-tight">Artificial Analysis</h1></div><BenchmarkEditButton benchmarkId={benchmark.id} compactMobile /></div>{children}</div>;
	if (epochCapabilitiesIndex) return <div className="flex min-w-0 flex-col"><div className="flex h-14 items-center justify-between gap-4 px-4 lg:px-6"><h1 className="flex items-center gap-3 text-sm font-semibold"><Image src="/benchmarks/epoch-ai.svg" alt="Epoch AI" width={116} height={22} className="h-[22px] w-auto dark:hidden" /><Image src="/benchmarks/epoch-ai_dark.svg" alt="Epoch AI" width={116} height={22} className="hidden h-[22px] w-auto dark:block" /></h1><BenchmarkEditButton benchmarkId={benchmark.id} compactMobile /></div>{children}</div>;

	return (
		<div className="flex flex-col">
			<EntityStickyHeader kind="benchmark" id={benchmark.suite?.id ?? benchmark.id} name={displayName} observeId="benchmark-detail-primary-header" baseHref={`/benchmarks/${benchmark.suite?.id ?? benchmark.id}`} navigation={[]} brandLogo={epochCapabilitiesIndex ? { light: "/benchmarks/epoch-ai.svg", dark: "/benchmarks/epoch-ai_dark.svg", width: 150, height: 26 } : undefined} />
			<div className="container mx-auto px-4 py-6 md:py-8">
				<div id="benchmark-detail-primary-header" className="mb-6 flex w-full items-start justify-between gap-4">
					<div className="flex min-w-0 items-center gap-4">
						<div className={epochCapabilitiesIndex ? "flex h-14 w-44 shrink-0 items-center justify-center rounded-md border border-border/70 bg-card/40 px-3" : "flex size-14 shrink-0 items-center justify-center rounded-md border border-border/70 bg-card/40"}>
							{artificialAnalysis ? <ArtificialAnalysisLogo size={32} /> : epochCapabilitiesIndex ? <><Image src="/benchmarks/epoch-ai.svg" alt="Epoch AI" width={150} height={26} className="h-[26px] w-auto dark:hidden" /><Image src="/benchmarks/epoch-ai_dark.svg" alt="" aria-hidden="true" width={150} height={26} className="hidden h-[26px] w-auto dark:block" /></> : publisher && publisherHref(publisher) ? <PublisherLogo publisher={publisher} size="lg" className="size-8" /> : <Trophy className="size-7 text-muted-foreground" />}
						</div>
						<div className="min-w-0">
							<h1 className={`${artificialAnalysis ? "text-xl sm:text-2xl" : "text-2xl"} font-semibold tracking-tight md:text-3xl`}>
								{displayName}
							</h1>
							<p className="mt-1.5 text-sm text-muted-foreground">{artificialAnalysis ? tChart("independentEvaluations") : epochCapabilitiesIndex ? t("independentEvaluations", { metric: "Capabilities Index" }) : publisher && publisherHref(publisher) ? <Link href={publisherHref(publisher)!} className="hover:text-foreground hover:underline">{t("board.byPublisher", { publisher })}</Link> : t("detailSubtitle")}</p>
						</div>
					</div>
					<BenchmarkEditButton benchmarkId={benchmark.id} compactMobile={artificialAnalysis} />
				</div>
				<div className="mt-6 min-h-full">{tocItems.length ? <div className="flex flex-col gap-6 lg:flex-row lg:items-start"><ModelPageToc items={tocItems} className="lg:h-full lg:w-40 lg:shrink-0 xl:w-44" /><div className="min-w-0 flex-1">{children}</div></div> : children}</div>
			</div>
		</div>
	);
}
