// Worker entry: the rollout canary (lib/start/canary.ts) decides whether this
// site answers or the request passes through to the previous site, then
// TanStack Start handles everything served here.
import { createServerEntry, createStartHandler, defaultStreamHandler } from "@tanstack/react-start/server";
import { withMarkdownForAgents } from "@/lib/markdown/markdownForAgents";
import { decideCanary, markResponse } from "@/lib/start/canary";
import { pageCacheRefreshRequest, takePageCacheRefresh } from "@/lib/start/pageCache";
import { waitUntil } from "@/lib/start/wait-until";

const startFetch = createStartHandler(defaultStreamHandler);

export default createServerEntry({
	async fetch(request, opts) {
		const decision = decideCanary(request, process.env);
		if (decision.target === "control") return decision.response;
		if (decision.target === "previous") {
			// On the phaseo.app route this goes to the origin (the previous
			// site), not back into this Worker.
			return markResponse(await fetch(request), "previous", decision.setCookies);
		}
		// Pages are also served as Markdown to agents (lib/markdown).
		const rendered = await withMarkdownForAgents(request, (pageRequest) => startFetch(pageRequest, opts));
		// A stale copy from the page cache: replace it with a background render
		// (a route render cannot outlive the response that started it).
		const { response, refresh } = takePageCacheRefresh(rendered);
		if (refresh) {
			await waitUntil(Promise.resolve(startFetch(pageCacheRefreshRequest(request), opts)).then((fresh) => fresh.body?.cancel()));
		}
		return markResponse(response, "this", decision.setCookies);
	},
});
