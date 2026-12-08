// One chunk of a locale's message catalogue (see i18n/messageChunks). The URL
// carries the build ID, so responses are immutable for a deployment.
import { createFileRoute } from "@tanstack/react-router";
import { getPublicMessages } from "@/i18n/messages";
import { isPublicLocale } from "@/i18n/locales";
import { isChunkId, pickChunk } from "@/i18n/messageChunks";

export const Route = createFileRoute("/api/i18n/$locale/$chunk")({
	server: {
		handlers: {
			GET: async ({ params }) => {
				if (!isPublicLocale(params.locale) || !isChunkId(params.chunk)) return new Response("Not found", { status: 404 });
				const messages = (await getPublicMessages(params.locale)) as unknown as Record<string, unknown>;
				const chunk = pickChunk(messages, params.chunk);
				if (chunk === undefined) return new Response("Not found", { status: 404 });
				return new Response(JSON.stringify(chunk), {
					headers: {
						"content-type": "application/json; charset=utf-8",
						"cache-control": "public, max-age=31536000, immutable",
					},
				});
			},
		},
	},
});
