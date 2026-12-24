import { afterEach, expect, it, vi } from "vitest";
import { chatRouter } from "./chat";

const { role } = vi.hoisted(() => ({ role: vi.fn() }));
vi.mock("@/auth/requireUser", () => ({
	hasOAuthClientToken: () => false,
	requireUser: async (req: Request) => req.headers.has("authorization") ? { id: "local-user" } : null,
}));
vi.mock("@/data/supabase", () => ({
	getDataClient: () => ({
		from: (table: string) => {
			expect(table).toBe("users");
			return { select: () => ({ eq: () => ({ maybeSingle: role }) }) };
		},
	}),
}));

const token = crypto.randomUUID();
const env = { GATEWAY_API_ORIGIN: "https://gateway.invalid", GATEWAY_INTERNAL_TEST_TOKEN: token };
const send = (route = "text", request = {}, headers = { authorization: "Bearer user" } as Record<string, string>, action?: string) =>
	chatRouter.request("/" + route, {
		method: "POST",
		headers: { ...headers, "x-simulator-user": "forged" },
		body: JSON.stringify({
			action, baseUrl: "https://untrusted.invalid", debug: true,
			requestBody: { model: "lab/atlas", input: "Sample", provider: { only: ["fake-provider"] }, ...request },
		}),
	}, env);

afterEach(() => vi.unstubAllGlobals());

it("denies unsigned, cross-site and revoked simulation requests without any gateway call", async () => {
	const fetcher = vi.fn();
	vi.stubGlobal("fetch", fetcher);
	role.mockResolvedValue({ data: { role: "admin" } });
	expect((await send("text", {}, {})).status).toBe(403);
	expect((await send("text", {}, { authorization: "Bearer user", "sec-fetch-site": "cross-site" })).status).toBe(403);
	role.mockResolvedValue({ data: { role: "owner" } });
	for (const route of ["text", "image", "video", "audio", "embeddings", "decisions", "moderation", "ocr", "rerank"]) {
		expect((await send(route)).status).toBe(403);
	}
	expect(fetcher).not.toHaveBeenCalled();
});

it.each([true, false])("forwards only the last user text and signed-in identity (stream %s)", async stream => {
	role.mockResolvedValue({ data: { role: "admin" } });
	const fetcher = vi.fn().mockResolvedValue(new Response("sample", {
		headers: { "content-type": stream ? "text/event-stream" : "application/json" },
	}));
	vi.stubGlobal("fetch", fetcher);
	const response = await send("text", {
		stream, tools: [{ type: "web_search" }], input: [
			{ role: "system", content: "secret" }, { role: "user", content: "old" },
			{ role: "user", content: [{ type: "input_text", text: "Test" }, { type: "input_file", file_data: "secret" }] },
		],
	});
	expect(response.status).toBe(200);
	expect(response.headers.get("cache-control")).toContain("no-store");
	expect(await response.text()).toBe("sample");
	expect(fetcher).toHaveBeenCalledOnce();
	const [url, options] = fetcher.mock.calls[0];
	expect(String(url)).toBe("https://gateway.invalid/internal/fake-provider/simulate");
	expect(options.headers).toEqual({ "Content-Type": "application/json", Authorization: "Bearer " + token, "x-simulator-user": "local-user" });
	expect(JSON.parse(options.body)).toEqual({ operation: "responses", chat: {}, model: "lab/atlas", prompt: "Test", stream });
});

it("never retries a simulation error, mixed provider list or unsupported operation on a live provider", async () => {
	role.mockResolvedValue({ data: { role: "admin" } });
	const fetcher = vi.fn().mockRejectedValue(new Error("offline"));
	vi.stubGlobal("fetch", fetcher);
	expect((await send("text", { provider: { only: ["live", "fake-provider"] } })).status).toBe(400);
	expect((await send("batches")).status).toBe(400);
	expect((await send("video")).status).toBe(502);
	expect(fetcher).toHaveBeenCalledOnce();
	expect(JSON.parse(fetcher.mock.calls[0][1].body)).toMatchObject({ operation: "video.generation", direct: true });
});
