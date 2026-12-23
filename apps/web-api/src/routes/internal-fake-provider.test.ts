import { afterEach, expect, it, vi } from "vitest";
import { internalRouter } from "./internal";

const { role } = vi.hoisted(() => ({ role: vi.fn() }));
vi.mock("@/auth/requireUser", () => ({ requireUser: async (req: Request) =>
	req.headers.has("authorization") ? { id: "local-user" } : null }));
vi.mock("@/data/supabase", async original => ({
	...await original<typeof import("@/data/supabase")>(),
	getDataClient: () => ({ from: () => ({ select: () => ({ eq: () => ({ maybeSingle: role }) }) }) }),
}));

const token = crypto.randomUUID();
const send = (headers: Record<string, string> = { authorization: "Bearer user" }, body = "{}") =>
	internalRouter.request("/fake-provider/chat/completions", { method: "POST", headers, body },
		{ GATEWAY_API_ORIGIN: "https://gateway.invalid", GATEWAY_INTERNAL_TEST_TOKEN: token });

afterEach(() => vi.unstubAllGlobals());

it("denies anonymous, non-admin, cross-site and oversized requests before contacting the simulator", async () => {
	const fetcher = vi.fn();
	vi.stubGlobal("fetch", fetcher);
	expect((await send({})).status).toBe(403);
	role.mockResolvedValue({ data: { role: "owner" } });
	expect((await send()).status).toBe(403);
	role.mockResolvedValue({ data: { role: "admin" } });
	expect((await send({ authorization: "Bearer user", "sec-fetch-site": "cross-site" })).status).toBe(403);
	expect((await send(undefined, "x".repeat(32769))).status).toBe(413);
	expect(fetcher).not.toHaveBeenCalled();
});

it("streams privately to a fixed endpoint without forwarding user credentials or following redirects", async () => {
	role.mockResolvedValue({ data: { role: "admin" } });
	const { readable, writable } = new TransformStream();
	const writer = writable.getWriter();
	const fetcher = vi.fn().mockResolvedValueOnce(new Response(readable, {
		headers: { "content-type": "text/event-stream", "set-cookie": "x=y" },
	})).mockResolvedValueOnce(Response.redirect("https://invalid.example/"));
	vi.stubGlobal("fetch", fetcher);
	const response = await send();
	expect(String(fetcher.mock.calls[0][0])).toBe("https://gateway.invalid/internal/fake-provider/chat/completions");
	expect(fetcher.mock.calls[0][1]).toMatchObject({ redirect: "manual", headers: { Authorization: "Bearer " + token } });
	expect(response.headers.get("cache-control")).toContain("no-store");
	expect(response.headers.has("set-cookie")).toBe(false);
	const reader = response.body!.getReader();
	const first = reader.read();
	await writer.write(new TextEncoder().encode("data: partial\n\n"));
	expect(new TextDecoder().decode((await first).value)).toBe("data: partial\n\n");
	await reader.cancel();
	expect((await send()).status).toBe(502);
	expect(fetcher).toHaveBeenCalledTimes(2);
});

it("derives the simulation owner from the authenticated account and forwards binary responses", async () => {
	const bytes = Uint8Array.of(1, 2, 3);
	const fetcher = vi.fn().mockResolvedValue(new Response(bytes, {
		headers: { "Content-Type": "audio/mpeg", "x-sample-bytes": "3" },
	}));
	vi.stubGlobal("fetch", fetcher);
	const submit = () => internalRouter.request("/fake-provider/simulate", {
		method: "POST", headers: { authorization: "Bearer user", "x-simulator-user": "forged" },
		body: JSON.stringify({ action: "poll", id: crypto.randomUUID() }),
	}, { GATEWAY_API_ORIGIN: "https://gateway.invalid", GATEWAY_INTERNAL_TEST_TOKEN: token });
	role.mockResolvedValue({ data: { role: "owner" } });
	expect((await submit()).status).toBe(403);
	expect(fetcher).not.toHaveBeenCalled();
	role.mockResolvedValue({ data: { role: "admin" } });
	const result = await submit();
	expect(String(fetcher.mock.calls[0][0])).toBe("https://gateway.invalid/internal/fake-provider/simulate");
	expect(fetcher.mock.calls[0][1].headers["x-simulator-user"]).toBe("local-user");
	expect(result.headers.get("x-sample-bytes")).toBe("3");
	expect(new Uint8Array(await result.arrayBuffer())).toEqual(bytes);
});
