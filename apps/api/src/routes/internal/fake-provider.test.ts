import { expect, it } from "vitest";
import { fakeProviderRoutes } from "./fake-provider";

const token = crypto.randomUUID();
const test = (options = {}, auth = token) => fakeProviderRoutes.request("/chat/completions", {
	method: "POST", headers: { authorization: "Bearer " + auth, "content-type": "application/json" },
	body: JSON.stringify({ model: "lab/any", messages: [{ role: "user", content: "hello" }], ...options }),
}, { GATEWAY_INTERNAL_TEST_TOKEN: token } as never);

it("requires internal authorization, bounds input and rejects routing overrides", async () => {
	expect((await test({}, "no")).status).toBe(401);
	expect((await test({ provider: "other" })).status).toBe(400);
	expect((await test({ model: "x".repeat(33000) })).status).toBe(413);
	expect((await test({ scenario: "interrupt" })).status).toBe(400);
});

it.each([false, true])("returns explicit errors without fallback for stream=%s", async stream => {
	const limited = await test({ stream, scenario: "limit" });
	expect(limited.status).toBe(429);
	expect(limited.headers.get("Retry-After")).toBe("2");
	expect((await test({ stream, scenario: "outage" })).status).toBe(503);
});

it("emits role, content, finish, usage and terminal frames in order", async () => {
	const response = await test({ stream: true, max_tokens: 2, stream_options: { include_usage: true } });
	expect(response.headers.get("content-type")).toContain("text/event-stream");
	const frames = (await response.text()).trim().split("\n\n");
	expect(frames.pop()).toBe("data: [DONE]");
	const data = frames.map(frame => JSON.parse(frame.slice(6)));
	expect(data[0].choices[0].delta.role).toBe("assistant");
	expect(data[3].choices[0].finish_reason).toBe("length");
	expect(data[4]).toMatchObject({ choices: [], usage: { completion_tokens: 2 } });
});

it("distinguishes incomplete transport from success", async () => {
	const body = await (await test({ stream: true, scenario: "interrupt" })).text();
	expect(body).toContain("chat.completion.chunk");
	expect(body).not.toContain("[DONE]");
	expect(body).not.toContain('"finish_reason":"stop"');
});
