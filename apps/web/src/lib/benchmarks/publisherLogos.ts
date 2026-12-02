/**
 * A publisher's logo. Marks that are dark on transparency would vanish on a dark page, so they either `invert`
 * there (single-colour marks) or name a `dark` file drawn for dark backgrounds.
 */
export type PublisherLogoSource = { src: string; dark?: string; invert?: boolean };

/**
 * Benchmark publishers' logos, keyed by the publisher name in v2_benchmark_sources (`publisher`, else `name`).
 * The files are each publisher's own site icon, under public/logos/benchmark-publishers, shown without a backing
 * tile. Publishers whose only icon is their host's (GitHub Pages, Hugging Face) or someone else's have none and show
 * an initial instead.
 */
const PUBLISHER_LOGOS: Readonly<Record<string, string | PublisherLogoSource>> = {
	"Abundant AI": { src: "/logos/benchmark-publishers/abundant-ai.svg", invert: true },
	"Aider (Paul Gauthier)": "/logos/aider.svg",
	"Andon Labs": { src: "/logos/benchmark-publishers/andon-labs.svg", invert: true },
	"ARC Prize Foundation": "/logos/benchmark-publishers/arc-prize-foundation.png",
	"Arena": { src: "/logos/benchmark-publishers/arena.png", invert: true },
	"Artificial Analysis": "/logos/benchmark-publishers/artificial-analysis.ico",
	"BenchFlow": { src: "/logos/benchmark-publishers/benchflow.png", invert: true },
	"Benchmark Heaven": "/logos/benchmark-publishers/benchmark-heaven.svg",
	"BoardBench": { src: "/logos/benchmark-publishers/boardbench.svg", invert: true },
	"boggs.tech": "/logos/benchmark-publishers/boggs-tech.png",
	"ClockBench": { src: "/logos/benchmark-publishers/clockbench.ico", invert: true },
	"Cognition": { src: "/logos/benchmark-publishers/cognition.svg", invert: true },
	"Company Agent Bench (Phil Chen and Josh Qin)": "/logos/benchmark-publishers/company-agent-bench.png",
	"Contra": "/logos/benchmark-publishers/contra.png",
	"Cursor": "/logos/benchmark-publishers/cursor.svg",
	"Datacurve": "/logos/benchmark-publishers/datacurve.svg",
	"Intelligence (formerly Design Arena)": { src: "/logos/benchmark-publishers/design-arena.svg", invert: true },
	"Dubesor": "/logos/benchmark-publishers/dubesor.ico",
	"DuelLab": "/logos/benchmark-publishers/duellab.svg",
	"Dylan Fetch": "/logos/benchmark-publishers/dylan-fetch.svg",
	"Epoch AI": "/logos/benchmark-publishers/epoch-ai.svg",
	"EQ-Bench (Sam Paech)": "/logos/benchmark-publishers/eq-bench.png",
	"ExploitBench (Carnegie Mellon University)": { src: "/logos/benchmark-publishers/exploitbench.svg", invert: true },
	"FrontierMemory": { src: "/logos/benchmark-publishers/frontiermemory.svg", invert: true },
	"FrontierSWE": { src: "/logos/benchmark-publishers/frontierswe.svg", invert: true },
	"Goodhart Labs": { src: "/logos/benchmark-publishers/goodhart-labs.svg", invert: true },
	"Google DeepMind (Kaggle Benchmarks)": "/logos/google.svg",
	"Julius AI": { src: "/logos/benchmark-publishers/julius-ai.png", invert: true },
	"LiveBench": "/logos/benchmark-publishers/livebench.png",
	"local-bench.ai": "/logos/benchmark-publishers/local-bench-ai.svg",
	"Markov Studios": "/logos/benchmark-publishers/markov-studios.png",
	"MathArena (SRI Lab, ETH Zurich)": "/logos/benchmark-publishers/matharena.ico",
	"Mercor": "/logos/benchmark-publishers/mercor.png",
	"METR": "/logos/benchmark-publishers/metr.png",
	"MineBench": "/logos/benchmark-publishers/minebench.png",
	"Nebius": "/logos/benchmark-publishers/nebius.svg",
	"Perpetual Research": { src: "/logos/benchmark-publishers/perpetual-research.svg", invert: true },
	"PostTrainBench": "/logos/benchmark-publishers/posttrainbench.svg",
	"Product Compass": "/logos/benchmark-publishers/product-compass.svg",
	"PromptArmor": "/logos/benchmark-publishers/promptarmor.png",
	"Ramp Labs": "/logos/benchmark-publishers/ramp-labs.png",
	"Scale AI": { src: "/logos/benchmark-publishers/scale-ai.svg", invert: true },
	"SemiAnalysis": "/logos/benchmark-publishers/semianalysis.svg",
	"SimpleBench": "/logos/benchmark-publishers/simplebench.ico",
	"Slopalytics": "/logos/benchmark-publishers/slopalytics.svg",
	"Snorkel AI": "/logos/benchmark-publishers/snorkel-ai.png",
	"Surge AI": "/logos/benchmark-publishers/surge-ai.png",
	"Terminal-Bench": "/logos/benchmark-publishers/terminal-bench.ico",
	"threejseval": "/logos/benchmark-publishers/threejseval.svg",
	"TIGER-AI-Lab": "/logos/benchmark-publishers/tiger-ai-lab.svg",
	"UniPat AI": { src: "/logos/benchmark-publishers/unipat-ai.png", invert: true },
	"Vals AI": { src: "/logos/benchmark-publishers/vals-ai.svg", dark: "/logos/benchmark-publishers/vals-ai_dark.svg" },
	"VoxelBench": "/logos/benchmark-publishers/voxelbench.png",
	"XLANG Lab, University of Hong Kong": { src: "/logos/benchmark-publishers/xlang-lab-university-of-hong-kong.png", invert: true },
	"Xplore": { src: "/logos/benchmark-publishers/xplore.svg", invert: true },
	"Zapier": "/logos/benchmark-publishers/zapier.png",
};

/** The logo for a publisher, or null when it has none. */
export function publisherLogo(publisher: string | null | undefined): PublisherLogoSource | null {
	const logo = publisher ? PUBLISHER_LOGOS[publisher] : undefined;
	if (!logo) return null;
	return typeof logo === "string" ? { src: logo } : logo;
}

/** The letter shown for a publisher without a logo: its first letter or digit. */
export function publisherInitial(publisher: string): string {
	return publisher.match(/[\p{L}\p{N}]/u)?.[0]?.toLocaleUpperCase() ?? "?";
}
