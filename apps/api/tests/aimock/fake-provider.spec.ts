import { createServer } from "node:http";
import { once } from "node:events";
import { Readable } from "node:stream";
import { expect, it } from "vitest";
import { passthroughWithPricing } from "@pipeline/after/streaming";
import { fakeProviderRoutes } from "@/routes/internal/fake-provider";
import { executeTextProtocol, readStreamFromResult } from "./harness";
import { setupRuntimeFromEnv, teardownTestRuntime } from "../helpers/runtime";
import { installLoopbackOnlyFetchGuard } from "../helpers/network-guard";

it("runs the OpenAI-compatible executor against a real loopback fake provider in both modes", async () => {
	const restore = installLoopbackOnlyFetchGuard();
	const token = crypto.randomUUID();
	const requests: string[] = [];
	const server = createServer(async (req, res) => {
		requests.push(req.url!);
		let body = "";
		for await (const chunk of req) body += chunk;
		const response = await fakeProviderRoutes.request(req.url!.slice("/v1".length), {
			method: req.method,
			headers: { authorization: req.headers.authorization ?? "", "content-type": "application/json" },
			body,
		}, { GATEWAY_INTERNAL_TEST_TOKEN: token } as never);
		res.writeHead(response.status, Object.fromEntries(response.headers));
		Readable.fromWeb(response.body!).pipe(res);
	});
	try {
		server.listen(0, "127.0.0.1");
		await once(server, "listening");
		const address = server.address();
		if (!address || typeof address === "string") throw Error("listener unavailable");
		setupRuntimeFromEnv({ TOGETHER_BASE_URL: "http://127.0.0.1:" + address.port, TOGETHER_API_KEY: token });
		const execute = (stream: boolean) => executeTextProtocol({
			providerId: "together", protocol: "openai.chat.completions", stream,
			body: { model: "lab/example", messages: [{ role: "user", content: "Hi 🌱" }], stream },
		});
		const buffered = await execute(false);
		expect(buffered.result.upstream.status).toBe(200);
		const payload = buffered.encoded as any;
		expect(payload.choices[0].message.content).toContain("Hi 🌱");
		const streaming = await execute(true);
		expect(streaming.result.upstream.status).toBe(200);
		// The adapter normalizes provider frames. The after stage owns the
		// client-facing terminal marker and final usage.
		const request = { model: "lab/example", stream: true, stream_options: { include_usage: true } };
		const response = await passthroughWithPricing({
			upstream: new Response(readStreamFromResult(streaming.result), { headers: streaming.result.upstream.headers }),
			ctx: { endpoint: "chat.completions", protocol: "openai.chat.completions", meta: {}, providers: [],
				requestId: streaming.requestId, model: request.model, body: request, rawBody: request, stream: true } as any,
			provider: "together",
			priceCard: null,
		});
		const reader = response.body!.pipeThrough(new TextDecoderStream()).getReader();
		let body = "";
		let reads = 0;
		while (true) {
			const { done, value } = await reader.read();
			if (done) break;
			reads++;
			body += value;
		}
		expect(reads).toBeGreaterThan(2);
		expect(body.trim()).toMatch(/data: \[DONE\]$/);
		const frames = body.trim().split("\n\n").slice(0, -1).map(line => JSON.parse(line.slice(6)));
		expect(frames.map(row => row.choices[0]?.delta?.content ?? "").join("")).toBe(payload.choices[0].message.content);
		expect(requests).toEqual(["/v1/chat/completions", "/v1/chat/completions"]);
	} finally {
		server.close();
		server.closeAllConnections();
		teardownTestRuntime();
		restore();
	}
});
