import { afterAll, expect, it, vi } from "vitest";
import server from "./server";

vi.stubEnv("CANARY_HOSTS", "phaseo.app");
vi.stubGlobal("fetch", vi.fn(async () => new Response("legacy")));
afterAll(() => {
	vi.unstubAllGlobals();
	vi.unstubAllEnvs();
});

vi.mock("@tanstack/react-start/server", () => ({
	createServerEntry: (entry: unknown) => entry,
	createStartHandler: () => () => new Response("app"),
	defaultStreamHandler: vi.fn(),
}));
vi.mock("@/lib/markdown/markdownForAgents", () => ({
	withMarkdownForAgents: (request: Request, render: typeof fetch) => render(request),
}));

it("redirects www callbacks to the canonical host with the original query", async () => {
	const response = await server.fetch(new Request("https://www.phaseo.app/auth/callback?code=test&next=%2Fmodels"));
	expect(response.status).toBe(308);
	expect(response.headers.get("location")).toBe("https://phaseo.app/auth/callback?code=test&next=%2Fmodels");
});

it.each(["/models", "/_next/old.js", "/_canary/off"])("keeps %s on the Worker", async path => {
	const response = await server.fetch(new Request("https://phaseo.app" + path, {
		headers: { cookie: "phaseo_web_canary=off" },
	}));
	expect(await response.text()).toBe("app");
});
