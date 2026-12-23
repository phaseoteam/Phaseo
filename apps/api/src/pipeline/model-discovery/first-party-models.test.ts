import { afterEach, expect, it, vi } from "vitest";
import { fetchDocumentationIds } from "./first-party-models";
import { assertSafeDiscoverySnapshot, fetchProviderModelsPayload } from "./helpers";
import { weeklyCoverage, weeklySlot } from "./weekly-coverage";

vi.mock("@/runtime/env", () => ({ getBindings: () => ({ ANTHROPIC_TEAM_API_KEY: "team" }) }));
afterEach(() => { vi.unstubAllGlobals(); });

it.each([
	["sourceful", ["<loc>https://www.riverflow.ai/models/riverflow-2.6-pro</loc><loc>https://www.riverflow.ai/models/other</loc>"], ["riverflow-2.6-pro"]],
	["ltx", ["[LTX](https://docs.ltx.io/models/ltx-2-5.md)"], ["ltx-2-5"]],
	["inworld", ["\x60inworld-tts-2\x60 \x60inworld-tts-2\x60", "\x60inworld/inworld-stt-1\x60"], ["inworld-tts-2", "inworld/inworld-stt-1"]],
	["voyage", ["| \x60voyage-4\x60 |", "  \x60rerank-3\x60"], ["rerank-3", "voyage-4"]],
	["black-forest-labs", [JSON.stringify({ paths: {
		"/v1/flux-tools/video": { post: {} }, "/v1/flux-status": { get: {} }, "/v1/delete": { post: {} },
	} })], ["flux-tools/video"]],
] as const)("reads only model entries from %s", async (provider, pages, expected) => {
	let index = 0;
	vi.stubGlobal("fetch", vi.fn(async () => new Response(pages[index++])));
	expect(await fetchDocumentationIds(provider, new AbortController().signal)).toEqual(expected);
});

it("rejects partial documentation snapshots", async () => {
	vi.stubGlobal("fetch", vi.fn().mockResolvedValueOnce(new Response("| \x60voyage-4\x60 |"))
		.mockResolvedValueOnce(new Response("no entries")));
	await expect(fetchDocumentationIds("voyage", new AbortController().signal)).rejects.toThrow("No model entries");
});

it("allows only the known AssemblyAI consolidation through removal confirmation", () => {
	const old = "af ar ca da de en es fi fr he hi it ja ko nl no pt ro ru sv tr ur vi yue zh".split(" ").map((id) => "assemblyai-tts-" + id);
	const current = ["assemblyai-tts-1", "assemblyai-tts-1-1"];
	assertSafeDiscoverySnapshot("assemblyai", old, current);
	assertSafeDiscoverySnapshot("assemblyai", [...old, ...current], current);
	expect(() => assertSafeDiscoverySnapshot("other", old, current)).toThrow();
	expect(() => assertSafeDiscoverySnapshot("assemblyai", [...old, "other"], current)).toThrow();
	expect(() => assertSafeDiscoverySnapshot("assemblyai", old, current.slice(1))).toThrow();
});

it("retries Anthropic authentication only at the official model endpoint", async () => {
	const fetcher = vi.fn().mockResolvedValueOnce(new Response("secret", { status: 401 }))
		.mockResolvedValueOnce(new Response("{}")).mockResolvedValueOnce(new Response("secret", { status: 401 }));
	vi.stubGlobal("fetch", fetcher);
	const provider = { providerId: "anthropic", providerName: "Anthropic", authStyle: "anthropic" as const,
		modelsEndpoint: "https://api.anthropic.com/v1/models" };
	await fetchProviderModelsPayload(provider, "old");
	expect(fetcher.mock.calls[1][1]).toMatchObject({ redirect: "manual", headers: { "x-api-key": "team" } });
	await expect(fetchProviderModelsPayload({ ...provider, modelsEndpoint: "https://example.org" }, "old"))
		.rejects.toThrow(/^HTTP 401$/);
	expect(fetcher).toHaveBeenCalledTimes(3);
});

it("rejects Anthropic redirects without retrying or forwarding a key", async () => {
	const fetcher = vi.fn().mockResolvedValue(new Response(null, { status: 302, headers: { Location: "https://example.org" } }));
	vi.stubGlobal("fetch", fetcher);
	await expect(fetchProviderModelsPayload({
		providerId: "anthropic", providerName: "Anthropic", authStyle: "anthropic",
		modelsEndpoint: "https://api.anthropic.com/v1/models",
	}, "old")).rejects.toThrow("HTTP 302");
	expect(fetcher).toHaveBeenCalledTimes(1);
	expect(fetcher.mock.calls[0][1].redirect).toBe("manual");
});

it("reports skipped checks and unmatched listings without leaking errors or duplicating aliases", () => {
	expect(weeklySlot("2026-12-21T09:00:00Z")).toBe(true);
	expect(weeklySlot("2026-12-21T09:03:00Z")).toBe(false);
	const row = { providerName: "Test", modelCount: null, durationMs: null, reason: "secret" };
	const text = weeklyCoverage([{ ...row, providerId: "alibaba", status: "ok" },
		{ ...row, providerId: "missing", status: "skipped" }], new Map([["alibaba", ["KNOWN", "new"]]]),
		new Map([["alibaba", new Set(["known"])]]), new Set(["alibaba-cloud", "other"]));
	expect(text).toContain("skipped (1): missing");
	expect(text).toContain("alibaba (1) new");
	expect(text).toContain("feed): other");
	expect(text).not.toContain("secret");
});
