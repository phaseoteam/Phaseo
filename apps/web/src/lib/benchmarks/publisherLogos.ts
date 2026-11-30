/**
 * Benchmark publishers' logos, keyed by the publisher name in v2_benchmark_sources (`publisher`, else `name`).
 * The files are each publisher's own site icon, under public/logos/benchmark-publishers. Publishers whose only icon
 * is their host's (GitHub Pages, Hugging Face) or someone else's have none and show an initial instead.
 */
const PUBLISHER_LOGOS: Readonly<Record<string, string>> = {
	"Abundant AI": "/logos/benchmark-publishers/abundant-ai.svg",
	"Aider (Paul Gauthier)": "/logos/aider.svg",
	"Andon Labs": "/logos/benchmark-publishers/andon-labs.svg",
	"ARC Prize Foundation": "/logos/benchmark-publishers/arc-prize-foundation.png",
	"Arena": "/logos/benchmark-publishers/arena.png",
	"Artificial Analysis": "/logos/benchmark-publishers/artificial-analysis.ico",
	"BenchFlow": "/logos/benchmark-publishers/benchflow.png",
	"Benchmark Heaven": "/logos/benchmark-publishers/benchmark-heaven.svg",
	"BoardBench": "/logos/benchmark-publishers/boardbench.svg",
	"boggs.tech": "/logos/benchmark-publishers/boggs-tech.png",
	"ClockBench": "/logos/benchmark-publishers/clockbench.ico",
	"Cognition": "/logos/benchmark-publishers/cognition.svg",
	"Company Agent Bench (Phil Chen and Josh Qin)": "/logos/benchmark-publishers/company-agent-bench.png",
	"Contra": "/logos/benchmark-publishers/contra.png",
	"Cursor": "/logos/benchmark-publishers/cursor.svg",
	"Datacurve": "/logos/benchmark-publishers/datacurve.svg",
	"Intelligence (formerly Design Arena)": "/logos/benchmark-publishers/design-arena.svg",
	"Dubesor": "/logos/benchmark-publishers/dubesor.ico",
	"DuelLab": "/logos/benchmark-publishers/duellab.svg",
	"Dylan Fetch": "/logos/benchmark-publishers/dylan-fetch.svg",
	"Epoch AI": "/logos/benchmark-publishers/epoch-ai.svg",
	"EQ-Bench (Sam Paech)": "/logos/benchmark-publishers/eq-bench.png",
	"ExploitBench (Carnegie Mellon University)": "/logos/benchmark-publishers/exploitbench.svg",
	"FrontierMemory": "/logos/benchmark-publishers/frontiermemory.svg",
	"FrontierSWE": "/logos/benchmark-publishers/frontierswe.svg",
	"Goodhart Labs": "/logos/benchmark-publishers/goodhart-labs.svg",
	"Google DeepMind (Kaggle Benchmarks)": "/logos/google.svg",
	"Julius AI": "/logos/benchmark-publishers/julius-ai.png",
	"LiveBench": "/logos/benchmark-publishers/livebench.png",
	"local-bench.ai": "/logos/benchmark-publishers/local-bench-ai.svg",
	"Markov Studios": "/logos/benchmark-publishers/markov-studios.png",
	"MathArena (SRI Lab, ETH Zurich)": "/logos/benchmark-publishers/matharena.ico",
	"Mercor": "/logos/benchmark-publishers/mercor.png",
	"METR": "/logos/benchmark-publishers/metr.png",
	"MineBench": "/logos/benchmark-publishers/minebench.png",
	"Nebius": "/logos/benchmark-publishers/nebius.svg",
	"Perpetual Research": "/logos/benchmark-publishers/perpetual-research.svg",
	"PostTrainBench": "/logos/benchmark-publishers/posttrainbench.svg",
	"Product Compass": "/logos/benchmark-publishers/product-compass.svg",
	"PromptArmor": "/logos/benchmark-publishers/promptarmor.png",
	"Ramp Labs": "/logos/benchmark-publishers/ramp-labs.png",
	"Scale AI": "/logos/benchmark-publishers/scale-ai.svg",
	"SemiAnalysis": "/logos/benchmark-publishers/semianalysis.svg",
	"SimpleBench": "/logos/benchmark-publishers/simplebench.ico",
	"Slopalytics": "/logos/benchmark-publishers/slopalytics.svg",
	"Snorkel AI": "/logos/benchmark-publishers/snorkel-ai.png",
	"Surge AI": "/logos/benchmark-publishers/surge-ai.png",
	"Terminal-Bench": "/logos/benchmark-publishers/terminal-bench.ico",
	"threejseval": "/logos/benchmark-publishers/threejseval.svg",
	"TIGER-AI-Lab": "/logos/benchmark-publishers/tiger-ai-lab.svg",
	"UniPat AI": "/logos/benchmark-publishers/unipat-ai.png",
	"Vals AI": "/logos/benchmark-publishers/vals-ai.svg",
	"VoxelBench": "/logos/benchmark-publishers/voxelbench.png",
	"XLANG Lab, University of Hong Kong": "/logos/benchmark-publishers/xlang-lab-university-of-hong-kong.png",
	"Xplore": "/logos/benchmark-publishers/xplore.svg",
	"Zapier": "/logos/benchmark-publishers/zapier.png",
};

/** The logo for a publisher, or null when it has none. */
export function publisherLogo(publisher: string | null | undefined): string | null {
	return publisher ? PUBLISHER_LOGOS[publisher] ?? null : null;
}

/** The letter shown for a publisher without a logo: its first letter or digit. */
export function publisherInitial(publisher: string): string {
	return publisher.match(/[\p{L}\p{N}]/u)?.[0]?.toLocaleUpperCase() ?? "?";
}
