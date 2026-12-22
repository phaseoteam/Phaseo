import type { ProviderConfig } from "./providers";

type Page = { url: string; pattern: RegExp | null };
const sources: Record<string, { name: string; pages: Page[] }> = {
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

export const documentationProviders: ProviderConfig[] = Object.entries(sources).map(([providerId, source]) => ({
	providerId, providerName: source.name, authStyle: "none", modelsEndpoint: source.pages[0].url,
}));

export async function fetchDocumentationIds(providerId: string, signal: AbortSignal): Promise<string[]> {
	const groups = await Promise.all(sources[providerId].pages.map(async ({ url, pattern }) => {
		const response = await fetch(url, { signal });
		if (!response.ok) throw new Error("HTTP " + response.status + " fetching " + url);
		const body = await response.text();
		const ids = pattern
			? Array.from(body.matchAll(pattern), (match) => match[1])
			: Object.entries(JSON.parse(body).paths as Record<string, { post?: unknown }>)
				.filter(([path, methods]) => /^\/v1\/flux-[\w./-]+$/.test(path) && methods.post)
				.map(([path]) => path.slice(4));
		if (!ids.length) throw new Error("No model entries in " + url);
		return ids;
	}));
	return [...new Set(groups.flat())].sort();
}
