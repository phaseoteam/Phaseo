import { afterEach, expect, it, vi } from "vitest";
import { loadOgLogo } from "./loadOgLogo";

const readAsset = vi.hoisted(() => vi.fn());
vi.mock("cloudflare:workers", () => ({ env: { ASSETS: { fetch: readAsset } } }));
vi.mock("@/lib/logos", () => ({ resolveLogo: () => ({ src: "/logos/openai_light.svg" }) }));

afterEach(() => {
	vi.useRealTimers();
	vi.restoreAllMocks();
});

it("inlines the lab logo without a public HTTP request", async () => {
	const network = vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("unexpected fetch"));
	readAsset.mockResolvedValueOnce(new Response("<svg/>", { headers: { "content-type": "image/svg+xml; charset=utf-8" } }));
	expect(await loadOgLogo("openai")).toBe("data:image/svg+xml;base64,PHN2Zy8+");
	expect(readAsset.mock.calls[0][0].url).toBe("https://assets.invalid/logos/openai_light.svg");
	expect(network).not.toHaveBeenCalled();
});

it("omits unavailable or non-image assets", async () => {
	readAsset.mockResolvedValueOnce(new Response("missing", { status: 404 }));
	expect(await loadOgLogo("openai")).toBeUndefined();
	readAsset.mockResolvedValueOnce(new Response("<html/>"));
	expect(await loadOgLogo("openai")).toBeUndefined();
});

it("aborts a stalled logo request", async () => {
	vi.useFakeTimers();
	readAsset.mockImplementationOnce((request: Request) => new Promise((_, reject) => {
		request.signal.addEventListener("abort", () => reject(request.signal.reason));
	}));
	const logo = loadOgLogo("openai");
	await vi.advanceTimersByTimeAsync(1000);
	expect(await logo).toBeUndefined();
});
