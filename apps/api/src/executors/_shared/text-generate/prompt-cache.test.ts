import { describe, expect, it } from "vitest";
import type { IRChatRequest } from "@core/ir";
import { withScopedPromptCacheKey } from "./prompt-cache";

const request: IRChatRequest = { model: "test", messages: [], stream: false };

describe("scoped prompt cache keys", () => {
	it.each(["openai", "openai-eu", "mistral", "mistral-eu", "mistral-zdr"])("supplies a stable opaque default for %s", async (providerId) => {
		const args = { workspaceId: "workspace-private", providerId };
		const first = await withScopedPromptCacheKey(request, args, "gateway");
		const second = await withScopedPromptCacheKey({ ...request, messages: [{ role: "user", content: [{ type: "text", text: "new turn" }] }] }, args, "gateway");
		expect(first.promptCacheKey).toMatch(/^ph_[a-f0-9]{60}$/);
		expect(second.promptCacheKey).toBe(first.promptCacheKey);
		expect(first.promptCacheKey).not.toContain("workspace-private");
		expect(request.promptCacheKey).toBeUndefined();
	});

	it.each(["mistral", "mistral-eu", "mistral-zdr"])("isolates caller keys across workspaces on %s", async (providerId) => {
		const ir = { ...request, promptCacheKey: "session-1" };
		const first = await withScopedPromptCacheKey(ir, { workspaceId: "a", providerId }, "gateway");
		const second = await withScopedPromptCacheKey(ir, { workspaceId: "b", providerId }, "gateway");
		expect(first.promptCacheKey).not.toBe(second.promptCacheKey);
		expect(first.promptCacheKey).not.toContain("session-1");
	});

	it.each(["mistral", "mistral-eu", "mistral-zdr"])("preserves customer-managed explicit keys on %s", async (providerId) => {
		const ir = { ...request, promptCacheKey: "customer-session" };
		expect(await withScopedPromptCacheKey(ir, { workspaceId: "a", providerId }, "byok")).toBe(ir);
	});

	it("isolates default BYOK routing keys across workspaces", async () => {
		const first = await withScopedPromptCacheKey(request, { workspaceId: "a", providerId: "mistral" }, "byok");
		const second = await withScopedPromptCacheKey(request, { workspaceId: "b", providerId: "mistral" }, "byok");
		expect(first.promptCacheKey).toMatch(/^ph_[a-f0-9]{60}$/);
		expect(second.promptCacheKey).not.toBe(first.promptCacheKey);
	});

	it("does not invent cache controls for unrelated providers or missing workspaces", async () => {
		expect(await withScopedPromptCacheKey(request, { workspaceId: "a", providerId: "anthropic" }, "gateway")).toBe(request);
		expect(await withScopedPromptCacheKey(request, { workspaceId: "", providerId: "openai" }, "gateway")).toBe(request);
	});
});
