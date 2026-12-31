import type { ProviderConfig } from "./providers";

type Page = { url: string; pattern: RegExp | null; row?: RegExp };
const sources: Record<string, { name: string; pages: Page[] }> = {
	// Separate snapshots keep public releases independent of account entitlements and API health.
	"baidu-docs": { name: "Baidu Qianfan docs", pages: [{
		url: "https://cloud.baidu.com/doc/qianfan/s/rmh4stp0j",
		pattern: /<tr>\s*<td>[^<]+<\/td>\s*<td>([\w./-]+)<\/td>/g,
	}] },
	"longcat-docs": { name: "LongCat docs", pages: [{
		url: "https://longcat.chat/platform/docs/",
		pattern: /<tr><td>(LongCat-[\w.-]+)<\/td>/g,
	}] },
	"darkbloom-docs": { name: "Darkbloom pricing", pages: [{
		url: "https://darkbloom.ai/pricing.md",
		pattern: /^\| *([\w./-]+) *\| *\$/gm,
	}] },
	"kt-docs": { name: "KT Token Factory catalogue", pages: [{
		url: "https://tokenfactory.kt.com/llms.txt",
		pattern: /https:\/\/tokenfactory\.kt\.com\/models\/[^\n\x60]*\):[^\n\x60]*\x60([\w./:-]+)\x60/g,
	}] },
	"mosi-docs": { name: "MOSS model families", pages: [{
		url: "https://www.moss-ai.com/llms.txt",
		pattern: /https:\/\/www\.moss-ai\.com\/models\/(moss-[\w.-]+)/g,
	}] },
	"pearl-research-docs": { name: "Pearl Research pricing", pages: [{
		url: "https://pearlresearch.ai/pricing",
		pattern: /aria-label="Copy ([\w.-]+\/[\w.-]+)"/g,
	}] },
	"anthropic-docs": { name: "Anthropic docs", pages: [{
		url: "https://platform.claude.com/docs/en/models/overview.md",
		row: /^\| Claude API ID \|.*$/gm, pattern: /\x60(claude-[\w.-]+)\x60/g,
	}] },
	"meta-docs": { name: "Meta docs", pages: [{
		url: "https://dev.meta.ai/docs/choose-a-model.md",
		row: /^\| \*\*Model IDs\*\*.*$/gm, pattern: /\x60([\w.-]+)\x60/g,
	}] },
	"lg-docs": { name: "LG EXAONE docs", pages: [{
		url: "https://docs.exaone.ai/en/docs/models",
		pattern: /<section id="([\w.-]*exaone[\w.-]*)"/g,
	}] },
	"hyperbolic-docs": { name: "Hyperbolic catalogue", pages: [{
		url: "https://www.hyperbolic.ai/inference",
		pattern: /class="hosted-model__id">([\w./-]+)</g,
	}] },
	"reka-docs": { name: "Reka docs", pages: [{
		url: "https://docs.reka.ai/chat/models.md",
		pattern: /^\|[ \t]*\x60([\w./-]+)\x60[ \t]*\|[ \t]*\d/gm,
	}] },
	"river-docs": { name: "River docs", pages: [{
		url: "https://docs.river.ai/guides/inference-models.md",
		pattern: /^\|[ \t]*\x60([\w./-]+)\x60[ \t]*\|[ \t]*\d/gm,
	}] },
	"stepfun-docs": { name: "StepFun docs", pages: [{
		url: "https://platform.stepfun.ai/docs/en/guides/models/overview.md",
		pattern: /https:\/\/platform\.stepfun\.ai\/docs\/en\/guides\/models\/(step[\w.-]+)\.md/g,
	}] },
	"particle-ai-docs": { name: "Particle model catalogue", pages: [{
		url: "https://docs.particle.ai/models-endpoint.md",
		row: /^## Public model IDs\s+(?:\|[^\r\n]*\r?\n?)+/gm,
		pattern: /^\|[^|]+\|[ \t]*\x60([\w.-]+\/[\w.-]+)\x60[ \t]*\|/gm,
	}] },
	"perplexity-docs": { name: "Perplexity Agent API docs", pages: [{
		url: "https://docs.perplexity.ai/docs/agent-api/models.md",
		pattern: /^(?:> )?\| \x60(perplexity\/[\w.-]+)\x60 *\| *\d/gm,
	}] },
	"canopy-wave-docs": { name: "Canopy Wave catalogue", pages: [{
		url: "https://canopywave.com/sitemap-0.xml",
		pattern: /<loc>https:\/\/canopywave\.com\/models\/([\w.-]+)\/?<\/loc>/g,
	}] },
	"crusoe-docs": { name: "Crusoe docs", pages: [{
		url: "https://docs.crusoe.ai/serverless-inference/available-models.md",
		pattern: /^\| *\[([\w.-]+\/[\w.-]+)\]\(/gm,
	}] },
	"infermatic-docs": { name: "Infermatic catalogue", pages: [{
		url: "https://infermatic.ai/models/",
		pattern: /<h3 class="mx-name">([\w ./()+:-]+)<\/h3>/g,
	}] },
	"modal-docs": { name: "Modal pricing", pages: [{
		url: "https://modal.com/docs/guide/model-api-pricing.md",
		pattern: /\]\(\/library\/([\w.-]+\/[\w.-]+)\)/g,
	}] },
	"sail-research-docs": { name: "Sail Research docs", pages: [{
		url: "https://docs.sailresearch.com/models.md",
		pattern: /\x60([\w./-]+)\x60 \(Copy \1\)/g,
	}] },
	"scaleway-docs": { name: "Scaleway docs", pages: [{
		url: "https://raw.githubusercontent.com/scaleway/docs-content/main/pages/generative-apis/model-capabilities/supported-models.mdx",
		pattern: /^\| *\[([\w.-]+)\]\(#/gm,
	}] },
	"tensorix-docs": { name: "TensorX decision models", pages: [{
		url: "https://docs.tensorx.ai/api-reference/decision-models.md",
		pattern: /^\| *\x60([\w.-]+\/[\w.-]+)\x60 *\|/gm,
	}] },
	sourceful: { name: "Sourceful", pages: [{
		url: "https://www.riverflow.ai/sitemap.xml",
		pattern: /<loc>https:\/\/www\.riverflow\.ai\/models\/(riverflow-[\w.-]+)\/?<\/loc>/g,
	}] },
	ltx: { name: "LTX", pages: [
		{ url: "https://docs.ltx.io/llms.txt", pattern: /https:\/\/docs\.ltx\.io\/models\/(ltx-[\w.-]+)\.md/g },
	] },
	inworld: { name: "Inworld", pages: [
		{ url: "https://docs.inworld.ai/tts/tts-models.md", pattern: /\x60(inworld-tts-[\w.-]+)\x60/g },
		{ url: "https://docs.inworld.ai/stt/overview.md", pattern: /\x60(inworld\/inworld-stt-[\w.-]+)\x60/g },
	] },
	voyage: { name: "Voyage", pages: [
		{ url: "https://docs.voyageai.com/docs/embeddings.md", pattern: /^\s*\|\s*\x60(voyage-[\w.-]+)\x60/gm },
		{ url: "https://docs.voyageai.com/docs/reranker.md", pattern: /^\s*\x60(rerank-[\w.-]+)\x60\s*$/gm },
	] },
	"black-forest-labs": { name: "Black Forest Labs", pages: [
		{ url: "https://api.bfl.ai/openapi.json", pattern: null },
	] },
};

export function catalogueProviderId(id: string): string {
	return Object.hasOwn(sources, id) ? id.replace(/-docs$/, "") : id;
}

export const documentationProviders: ProviderConfig[] = Object.entries(sources).map(([providerId, source]) => ({
	providerId, providerName: source.name, authStyle: "none", modelsEndpoint: source.pages[0].url,
}));

export async function fetchDocumentationIds(providerId: string, signal: AbortSignal): Promise<string[]> {
	const groups = await Promise.all(sources[providerId].pages.map(async ({ url, pattern, row }) => {
		const response = await fetch(url, { signal });
		if (!response.ok) throw new Error("HTTP " + response.status + " fetching " + url);
		const body = await response.text();
		const ids = pattern
			? Array.from((row ? body.match(row)?.join("\n") ?? "" : body).matchAll(pattern), (match) => match[1])
			: Object.entries(JSON.parse(body).paths as Record<string, { post?: unknown }>)
				.filter(([path, methods]) => /^\/v1\/flux-[\w./-]+$/.test(path) && methods.post)
				.map(([path]) => path.slice(4));
		if (!ids.length) throw new Error("No model entries in " + url);
		return ids;
	}));
	return [...new Set(groups.flat())].sort();
}
