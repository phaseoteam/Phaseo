import { afterEach, expect, it, vi } from "vitest";
import { fetchModelCards, phaseoModelCardUrls } from "@phaseo/model-announcement-cards";
import { discordBody } from "@phaseo/model-announcement-cards";

afterEach(() => vi.unstubAllGlobals());

const card = "https://phaseo.app/og/models/lab/model";
const png = Uint8Array.from(atob("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aZ1sAAAAASUVORK5CYII="), c => c.charCodeAt(0));

it("only fetches canonical Phaseo card URLs, never admin-supplied external URLs", async () => {
	const external = "https://example.com/og/models/lab/model";
	const credentials = "https://user:pass@phaseo.app/og/models/lab/model";
	const embeds = [{ image: { url: card } }, { image: { url: external } }, { image: { url: credentials } }, { image: { url: card } }];
	expect(phaseoModelCardUrls(embeds)).toEqual([card]);
	const fetchMock = vi.fn(async () => new Response(png, { headers: { "content-type": "image/png" } }));
	vi.stubGlobal("fetch", fetchMock);
	const images = await fetchModelCards([card, external, credentials]);
	expect(fetchMock).toHaveBeenCalledTimes(1);
	expect(fetchMock).toHaveBeenCalledWith(card, expect.objectContaining({ redirect: "manual" }));
	const body = discordBody({ embeds }, images);
	expect(body).toBeInstanceOf(FormData);
	const parsed = JSON.parse((body as FormData).get("payload_json") as string);
	expect(parsed.embeds[0].image.url).toBe("attachment://model-0.png");
	expect(parsed.embeds[1].image.url).toBe(external);
});

it.each([
	{ status: 404, headers: { "content-type": "image/png" } },
	{ status: 302, headers: { location: "https://example.com", "content-type": "image/png" } },
	{ status: 200, headers: { "content-type": "text/html" } },
	{ status: 200, headers: { "content-type": "image/png" }, invalid: true },
])("does not treat a failed or invalid card as ready (%j)", async ({ invalid, ...init }) => {
	vi.stubGlobal("fetch", vi.fn(async () => new Response(invalid ? "not a PNG" : png, init)));
	expect((await fetchModelCards([card])).size).toBe(0);
});
