import { describe, expect, it, vi } from "vitest";
import { ChatCompletionsSchema } from "@core/schemas";
import { decodeOpenAIChatRequest } from "@protocols/openai-chat/decode";
import { irToOpenAIChat } from "../../transform-chat";
import { getBatchFileMeta } from "@core/batch-jobs";
import { checkMoonshotMedia } from "./media";
import { signatureRequestHeaders, withMoonshotSignature } from "./signature";

vi.mock("@core/batch-jobs", () => ({ getBatchFileMeta: vi.fn() }));

describe("Kimi media", () => {
	it("keeps inline media intact through chat decode and Moonshot encoding", async () => {
		const content = [
			{ type: "image_url", image_url: { url: "data:image/png;base64,YWJj" } },
			{ type: "video_url", video_url: { url: "data:video/mp4;base64,YWJj" } },
		];
		const payload = ChatCompletionsSchema.parse({ model: "moonshotai/kimi-k3.2-flash", messages: [{ role: "user", content }] });
		const wire = irToOpenAIChat(decodeOpenAIChatRequest(payload), "kimi-k3.2-flash", "moonshotai");
		expect(wire.messages[0].content).toEqual(content);
		expect(await checkMoonshotMedia(wire, "ws")).toBeNull();
	});

	it.each([{ status: "deleted" }, { purpose: "batch" }, { keySource: "byok" }, { provider: "openai" }])("rejects incompatible file metadata %o", async (extra) => {
		vi.mocked(getBatchFileMeta).mockResolvedValueOnce({ provider: "moonshotai", keySource: "gateway", purpose: "image", ...extra } as NonNullable<Awaited<ReturnType<typeof getBatchFileMeta>>>);
		const wire = { messages: [{ content: [{ type: "image_url", image_url: "ms://abc" }] }] };
		expect((await checkMoonshotMedia(wire, "ws"))?.upstream.status).toBe(404);
	});

	it.each(["image", "video"])("normalizes %s shorthand and scopes managed references", async (purpose) => {
		const type = purpose + "_url";
		const payload = ChatCompletionsSchema.parse({
			model: "moonshotai/kimi-k3.2-flash",
			messages: [{ role: "user", content: [{ type, [type]: "ms://abc" }] }],
		});
		expect(payload.messages[0].content).toEqual([{ type, [type]: { url: "ms://abc" } }]);
		const wire = irToOpenAIChat(decodeOpenAIChatRequest(payload), "kimi-k3.2-flash", "moonshotai");
		expect(wire.messages[0].content).toEqual(payload.messages[0].content);
		vi.mocked(getBatchFileMeta).mockImplementation(async (workspaceId, fileId) =>
			workspaceId === "ws" && fileId === "abc"
				? { provider: "moonshotai", keySource: "gateway", purpose }
				: null,
		);
		expect(await checkMoonshotMedia(wire, "ws")).toBeNull();
		expect(getBatchFileMeta).toHaveBeenCalledWith("ws", "abc");
		expect((await checkMoonshotMedia(wire, "other"))?.upstream.status).toBe(404);
		expect(getBatchFileMeta).toHaveBeenLastCalledWith("other", "abc");
	});
});

describe("Kimi request signature", () => {
	it("scopes the nonce to Moonshot", () => {
		expect(signatureRequestHeaders("moonshotai", "abc")).toEqual({ "X-Msh-Request-Nonce": "abc" });
		expect(signatureRequestHeaders("openai", "abc")).toEqual({});
		expect(signatureRequestHeaders("moonshotai", "abc, xyz")).toEqual({});
	});
	it.each(["application/json", "text/event-stream"])("preserves %s and only returns requested proof", async (type) => {
		const response = new Response("body", { headers: { "content-type": type } });
		const upstream = new Response(null, { headers: { "Msh-Request-Signature": "reqsigv1_test", "Msh-Request-Timestamp": "123", "set-cookie": "private" } });
		expect(withMoonshotSignature(response, "moonshotai", upstream)).toBe(response);
		expect(withMoonshotSignature(response, "other", upstream, "abc")).toBe(response);
		const signed = withMoonshotSignature(response, "moonshotai", upstream, "abc");
		expect(signed.headers.get("Msh-Request-Signature")).toBe("reqsigv1_test");
		expect(signed.headers.get("Msh-Request-Timestamp")).toBe("123");
		expect(signed.headers.get("content-type")).toBe(type);
		expect(signed.headers.has("set-cookie")).toBe(false);
		expect(await signed.text()).toBe("body");
	});
});
