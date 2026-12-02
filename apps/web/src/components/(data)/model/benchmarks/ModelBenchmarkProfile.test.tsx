/** @vitest-environment jsdom */
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { AppIntlProvider } from "@/i18n/react";
import { englishCatalogueMessages, englishCommonMessages } from "@/i18n/default-messages";
import type { ProfileRow } from "@/lib/benchmarks/boardResults";

vi.mock("@/i18n/navigation", () => ({
	Link: ({ href, children, ...props }: { href: string; children: ReactNode }) => <a href={href} {...props}>{children}</a>,
}));

const { ModelBenchmarkProfile } = await import("./ModelBenchmarkProfile");

let root: Root;
let container: HTMLDivElement;

beforeEach(() => {
	Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
	container = document.createElement("div");
	document.body.appendChild(container);
	root = createRoot(container);
});

afterEach(() => {
	act(() => root.unmount());
	container.remove();
});

const row = (benchmarkId: string, benchmarkName: string, publisher: string | undefined, category: string, extra: Partial<ProfileRow> = {}): ProfileRow => ({
	id: benchmarkId,
	benchmarkId,
	benchmarkName,
	category,
	higherIsBetter: true,
	score: 50,
	selfReported: false,
	publisher,
	sourceName: publisher,
	rank: 3,
	rankedModels: 40,
	...extra,
});

it("shows the main publishers' sections, then every other benchmark by category with no publisher sections", () => {
	act(() => root.render(
		<QueryClientProvider client={new QueryClient()}>
			<AppIntlProvider timeZone="UTC" locale="en-GB" messages={{ Catalogue: englishCatalogueMessages, Common: englishCommonMessages }}>
				<ModelBenchmarkProfile rows={[
					row("vals-index", "Vals Index", "Vals AI", "general"),
					row("lmarena-text", "LMArena Text", "Arena", "general", { score: 1400 }),
					row("arena-hard", "Arena Hard", "boggs.tech", "general"),
					row("ruler", "RULER", "Benchmark Heaven", "long-context"),
					row("nyt-connections", "NYT Connections", "Lech Mazur", "reasoning"),
					row("gpqa", "GPQA", undefined, "reasoning"),
				]} />
			</AppIntlProvider>
		</QueryClientProvider>,
	));
	const sections = Array.from(container.querySelectorAll("section[aria-label]")).map((section) => section.getAttribute("aria-label"));
	expect(sections).toEqual(expect.arrayContaining(["Vals AI", "Arena"]));
	expect(sections).not.toContain("boggs.tech");
	expect(sections).not.toContain("Benchmark Heaven");
	const more = container.querySelector("section[aria-labelledby=more-benchmarks-heading]")!;
	expect(more.querySelector("h4")?.textContent).toContain("More benchmarks");
	const categories = Array.from(more.querySelectorAll("section[aria-label]")).map((section) => section.getAttribute("aria-label"));
	expect(categories).toEqual(expect.arrayContaining(["Reasoning", "General", "Long context"]));
	expect(more.textContent).toContain("Arena Hard");
	expect(more.textContent).toContain("NYT Connections");
	// Main publishers link to their pages; other sources never do.
	const links = Array.from(container.querySelectorAll("a")).map((link) => link.getAttribute("href"));
	expect(links).toContain("/benchmarks/publishers/vals-ai");
	expect(links.some((href) => href?.startsWith("/benchmarks/publishers/") && !/vals-ai|arena$/.test(href))).toBe(false);
});
