import { Link } from "@/i18n/navigation";
import { useLocale, useTranslations } from "@/i18n/react";
import { ArrowUpRight } from "lucide-react";
import { ArtificialAnalysisLogo } from "@/components/ArtificialAnalysisLogo";
import { artificialAnalysisMetrics } from "@/lib/benchmarks/artificialAnalysis";
import type { BenchmarkCard, BenchmarkDirectoryEntry } from "@/lib/fetchers/benchmarks/types";
import { BenchmarksDirectory } from "./BenchmarksDirectory";
import { PublisherLogo } from "@/components/(data)/benchmark/PublisherLogo";
import { summarisePublishers } from "@/lib/benchmarks/publishers";
import { publisherShortName } from "@/lib/benchmarks/boardResults";

export default function BenchmarksDisplay({ benchmarks, directory = [] }: { benchmarks: BenchmarkCard[]; directory?: BenchmarkDirectoryEntry[] }) {
  const locale = useLocale();
  const t = useTranslations("Catalogue.benchmarks");
  const rankingT = useTranslations("Catalogue.rankings");
  const artificialAnalysis = benchmarks.find((benchmark) => benchmark.benchmark_id === "artificial-analysis");
  // Before the directory endpoint is live the plain benchmark list stands in, with counts only.
  const entries: BenchmarkDirectoryEntry[] = directory.length ? directory : benchmarks.filter((benchmark) => benchmark.benchmark_id !== "artificial-analysis" && (benchmark.total_models ?? 0) > 0).map((benchmark) => ({ id: benchmark.benchmark_id, name: benchmark.benchmark_name, higherIsBetter: true, models: benchmark.total_models ?? 0, results: benchmark.total_models ?? 0, independent: 0 }));
  return <div className="space-y-8">
    <div><h1 className="text-3xl font-semibold tracking-tight">{t("title")}</h1><p className="mt-2 text-sm text-muted-foreground">{t("directoryDescription")}</p></div>
    {artificialAnalysis ? <section className="overflow-hidden rounded-md border bg-card" aria-label={t("featuredAnalysis")}>
      <div className="flex flex-wrap items-center justify-between gap-3 border-b px-5 py-4">
        <div className="flex items-center gap-3"><ArtificialAnalysisLogo /><div><h2 className="font-semibold">Artificial Analysis</h2><p className="text-xs text-muted-foreground">{t("featuredDescription")}</p></div></div>
        <a href="https://artificialanalysis.ai/models" target="_blank" rel="noreferrer" className="text-xs text-muted-foreground hover:underline">{rankingT("sourceLabel")}: Artificial Analysis ↗</a>
      </div>
      <div className="grid grid-cols-2 lg:grid-cols-4">
        {artificialAnalysisMetrics.filter((metric) => artificialAnalysis.metrics?.some((item) => item.key === metric.key && item.total_models > 0)).map((metric) => {
          const benchmark = artificialAnalysis.metrics?.find((item) => item.key === metric.key);
          return <Link key={metric.key} href={`/benchmarks/artificial-analysis?metric=${metric.key}`} className="group space-y-3 border-b p-4 transition-colors hover:bg-muted/40 odd:border-r lg:border-b-0 lg:border-r lg:last:border-r-0 sm:p-5">
            <span className="flex items-center justify-between font-medium">{rankingT(`benchmarkMetrics.${metric.key}`)}<ArrowUpRight className="size-4 text-muted-foreground group-hover:text-foreground" /></span>
            <p className="min-h-10 text-sm text-muted-foreground">{t(`metricDescriptions.${metric.key}`)}</p>
            <p className="text-xs tabular-nums">{benchmark ? t("evaluatedModels", { count: new Intl.NumberFormat(locale).format(benchmark.total_models ?? 0) }) : t("viewResults")}</p>
          </Link>;
        })}
      </div>
    </section> : null}
    <PublisherStrip entries={entries} />
    <BenchmarksDirectory entries={entries} />
  </div>;
}

/** How many publishers the strip names before linking to the full list. */
const STRIP_LIMIT = 12;

/** The publishers with the most boards, each linking to its page, and a link to every publisher. */
function PublisherStrip({ entries }: { entries: BenchmarkDirectoryEntry[] }) {
  const t = useTranslations("Catalogue.benchmarks");
  const locale = useLocale();
  const number = new Intl.NumberFormat(locale);
  const publishers = summarisePublishers(entries);
  if (!publishers.length) return null;
  return <section aria-labelledby="benchmark-publishers-heading" className="space-y-3">
    <div className="flex items-baseline justify-between gap-4">
      <h2 id="benchmark-publishers-heading" className="text-lg font-semibold">{t("directory.publishersTitle")}</h2>
      <Link href="/benchmarks/publishers" className="text-xs text-muted-foreground hover:text-foreground hover:underline">{t("directory.allPublishers", { count: number.format(publishers.length) })}</Link>
    </div>
    <ul className="grid grid-cols-2 gap-x-6 sm:grid-cols-3 lg:grid-cols-5">
      {publishers.slice(0, STRIP_LIMIT).map((item) => <li key={item.publisher} className="border-b">
        <Link href={item.href} className="group flex items-center gap-2.5 py-2.5">
          <PublisherLogo publisher={item.publisher} size="md" />
          <span title={item.publisher} className="min-w-0 flex-1 truncate text-sm group-hover:underline">{publisherShortName(item.publisher)}</span>
          <span className="shrink-0 text-xs tabular-nums text-muted-foreground">{number.format(item.boards)}</span>
        </Link>
      </li>)}
    </ul>
  </section>;
}
