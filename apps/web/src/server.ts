import { createServerEntry, createStartHandler, defaultStreamHandler } from "@tanstack/react-start/server";
import { withMarkdownForAgents } from "@/lib/markdown/markdownForAgents";
import { pageCacheRefreshRequest, takePageCacheRefresh } from "@/lib/start/pageCache";
import { waitUntil } from "@/lib/start/wait-until";

const startFetch = createStartHandler(defaultStreamHandler);

export default createServerEntry({
	async fetch(request, opts) {
		const url = new URL(request.url);
		if (url.hostname === "www.phaseo.app") {
			url.host = "phaseo.app";
			url.protocol = "https:";
			return Response.redirect(url.href, 308);
		}
		// Pages are also served as Markdown to agents (lib/markdown).
		const rendered = await withMarkdownForAgents(request, (pageRequest) => startFetch(pageRequest, opts));
		// A stale copy from the page cache: replace it with a background render
		// (a route render cannot outlive the response that started it).
		const { response, refresh } = takePageCacheRefresh(rendered);
		if (refresh) {
			await waitUntil(Promise.resolve(startFetch(pageCacheRefreshRequest(request), opts)).then((fresh) => fresh.body?.cancel()));
		}
		const marked = new Response(response.body, response);
		marked.headers.set("x-phaseo-web", "tanstack");
		return marked;
	},
});
