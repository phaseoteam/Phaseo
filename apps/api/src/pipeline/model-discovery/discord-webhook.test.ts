import { afterEach, expect, it, vi } from "vitest";
import { sendDiscordWebhookPayload, type DiscordWebhookPayload } from "./discord-webhook";

const payload: DiscordWebhookPayload = {
	content: "New models",
	username: "Phaseo",
	allowed_mentions: { parse: [], roles: ["123"], users: [] },
	embeds: ["a", "b", "c"].map((title) => ({
		title, color: 1, footer: { text: "Phaseo" }, image: { url: `https://phaseo.app/og/models/${title}` },
	})),
};

afterEach(() => vi.unstubAllGlobals());

it("uploads only visible cards and preserves the original URL for a missing card", async () => {
	const post = vi.fn(async (_url: string, _init: RequestInit) => new Response(null, { status: 204 }));
	vi.stubGlobal("fetch", post);
	const images = new Map(["c", "private", "a"].map((id) => [
		`https://phaseo.app/og/models/${id}`, new Blob([id], { type: "image/png" }),
	]));
	await sendDiscordWebhookPayload("https://discord.test/hook", payload, images);
	const request = new Request(...post.mock.calls[0]);
	const form = await request.formData();
	const sent = JSON.parse(String(form.get("payload_json")));
	expect(sent.allowed_mentions).toEqual(payload.allowed_mentions);
	expect(sent.attachments).toHaveLength(2);
	expect(sent.embeds[1]).toEqual(payload.embeds?.[1]);
	expect(form.has("files[2]")).toBe(false);
	for (const [id, position] of [0, 2].entries()) {
		const file = form.get(`files[${id}]`) as File;
		expect(file.type).toBe("image/png");
		expect(await file.text()).toBe(sent.embeds[position].title);
		expect(sent.attachments[id]).toEqual({ id, filename: file.name });
		expect(sent.embeds[position].image.url).toBe(`attachment://${file.name}`);
	}
});

it("retains JSON delivery without cards and propagates Discord failures without sending twice", async () => {
	const post = vi.fn(async () => new Response("rate limited", { status: 429 }));
	vi.stubGlobal("fetch", post);
	await expect(sendDiscordWebhookPayload("https://discord.test/hook", payload, new Map())).rejects.toThrow("429");
	expect(post).toHaveBeenCalledTimes(1);
	expect(post).toHaveBeenCalledWith(expect.any(String), expect.objectContaining({
		headers: { "Content-Type": "application/json" }, body: JSON.stringify(payload),
	}));
});
