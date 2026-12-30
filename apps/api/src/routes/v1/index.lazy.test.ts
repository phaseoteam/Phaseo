import { Hono } from "hono";
import { expect, it, vi } from "vitest";
import { v1Router } from "./index";

const loaded = vi.hoisted(() => vi.fn());
vi.mock("./data", () => {
	loaded();
	return { inferenceRouter: new Hono().post("/chat/completions", c => c.text("fixture")) };
});
vi.mock("./control", () => ({
	platformRouter: new Hono().get("/health/detail", c => c.text("detail")),
}));
vi.mock("./experiments", () => ({ experimentsRoutes: new Hono() }));

it("keeps health cheap and dispatches mounted inference and control routes", async () => {
	const app = new Hono().route("/v1", v1Router);
	const health = await app.request("/v1/health");
	expect(await health.json()).toEqual({ status: "ok" });
	expect(health.headers.get("Access-Control-Allow-Origin")).toBe("*");
	expect(loaded).not.toHaveBeenCalled();
	expect(await (await app.request("/v1/chat/completions", { method: "POST" })).text()).toBe("fixture");
	expect(loaded).toHaveBeenCalledTimes(1);
	expect((await app.request("/v1/health/detail", { method: "HEAD" })).status).toBe(200);
	expect(await (await app.request("/v1/health/detail")).text()).toBe("detail");
});
