import { describe, expect, it, vi } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { createHash, randomUUID } from "node:crypto";
import { tmpdir } from "node:os";
import path from "node:path";
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { McpError } from "@modelcontextprotocol/sdk/types.js";
import { WorkspaceRuntime } from "./workspaceRuntime";
import { OrbitService } from "./orbitService";
import type { AgentAdapter } from "./agentAdapter";
import { watchLabel } from "../shared/orbits";

type Happened = { cursor: number; name: string; data: Record<string, unknown> };
const subscription = "io.modelcontextprotocol/subscriptionId";

/**
 * A mail and incidents service that offers the MCP Events extension: email.received is polled, incident.created can be
 * streamed, invoice.paid only goes to a webhook. What happened is kept across connections, like a real mailbox.
 */
function eventsService() {
	const happened: Happened[] = [];
	const streams = new Set<{ name: string; matches: (event: Happened) => boolean; send: (event: Happened) => Promise<void>; end: (method: string, params: Record<string, unknown>) => Promise<void> }>();
	const polls: { name: string; cursor: unknown }[] = [];
	const filters: Record<string, string[]> = { "email.received": ["from"], "incident.created": ["severity"] };
	const matcher = (name: string, args: Record<string, unknown> = {}) => {
		const unknown = Object.keys(args).filter(key => !filters[name]?.includes(key));
		if (unknown.length) throw new McpError(-32602, `Unknown argument ${unknown.join(", ")}`);
		return (event: Happened) => event.name === name && Object.entries(args).every(([key, value]) => key === "from" ? String(event.data.from).endsWith(String(value).replace(/^\*/, "")) : event.data[key] === value);
	};
	const connect = async () => {
		const server = new Server({ name: "mail", version: "1.0.0" }, { capabilities: { extensions: { "io.modelcontextprotocol/events": {} } } });
		server.fallbackRequestHandler = async (request, extra) => {
			const params = (request.params ?? {}) as { name?: string; arguments?: Record<string, unknown>; cursor?: string | null };
			const latest = happened.at(-1)?.cursor ?? 0;
			if (request.method === "events/list") return { events: [
				{ name: "email.received", description: "A new email arrives", delivery: ["poll"], inputSchema: { type: "object", properties: { from: { type: "string", description: "Glob for the sender" } } } },
				{ name: "incident.created", description: "An incident opens", delivery: ["push", "poll"], inputSchema: { type: "object", properties: { severity: { type: "string", enum: ["P1", "P2"] } } } },
				{ name: "invoice.paid", delivery: ["webhook"] },
			] };
			if (!params.name || !filters[params.name]) throw new McpError(-32023, `No event ${params.name}`);
			const matches = matcher(params.name, params.arguments);
			const from = params.cursor === null || params.cursor === undefined ? latest : Number(params.cursor);
			if (request.method === "events/poll") {
				polls.push({ name: params.name, cursor: params.cursor });
				const events = happened.filter(event => event.cursor > from && matches(event)).map(event => ({ eventId: `evt_${event.cursor}`, name: event.name, timestamp: "2026-12-09T12:00:00Z", data: event.data, cursor: String(event.cursor) }));
				return { events, cursor: String(latest), truncated: false, hasMore: false, nextPollMs: 20 };
			}
			if (request.method === "events/stream") {
				const meta = { [subscription]: extra.requestId };
				await extra.sendNotification({ method: "notifications/events/active", params: { cursor: String(latest), truncated: false, heartbeatMs: 60_000, _meta: meta } } as never);
				for (const event of happened.filter(event => event.cursor > from && matches(event))) await extra.sendNotification({ method: "notifications/events/event", params: { eventId: `evt_${event.cursor}`, name: event.name, timestamp: "2026-12-09T12:00:00Z", data: event.data, cursor: String(event.cursor), _meta: meta } } as never);
				return new Promise(resolve => {
					const stream = {
						name: params.name!, matches,
						send: (event: Happened) => extra.sendNotification({ method: "notifications/events/event", params: { eventId: `evt_${event.cursor}`, name: event.name, timestamp: "2026-12-09T12:00:00Z", data: event.data, cursor: String(event.cursor), _meta: meta } } as never),
						end: async (method: string, values: Record<string, unknown>) => { await extra.sendNotification({ method, params: { ...values, _meta: meta } } as never); streams.delete(stream); resolve({ _meta: meta }); },
					};
					streams.add(stream);
					extra.signal.addEventListener("abort", () => streams.delete(stream));
				});
			}
			throw new McpError(-32601, "Method not found");
		};
		const [client, transport] = InMemoryTransport.createLinkedPair();
		await server.connect(transport);
		return { transport: client };
	};
	const happen = async (name: string, data: Record<string, unknown>) => {
		const event = { cursor: (happened.at(-1)?.cursor ?? 0) + 1, name, data };
		happened.push(event);
		for (const stream of [...streams]) if (stream.matches(event)) await stream.send(event);
	};
	return { connect, happen, streams, polls };
}

function fixture(service = eventsService()) {
	const directory = mkdtempSync(path.join(tmpdir(), "phaseo-orbit-events-"));
	const texts: string[] = [];
	const run = vi.fn<AgentAdapter["run"]>(async (_task, _cwd, text) => { texts.push(text); });
	const runtime = new WorkspaceRuntime(directory, () => ({ run, cancel: async () => {} }));
	const start = () => new OrbitService(runtime, { mcpTransport: () => service.connect(), watchTiming: { debounceMs: 10, minIntervalMs: 0, retryMs: [20], readMs: 2000, pollMs: { floor: 10, fallback: 20, ceiling: 50 }, heartbeatMs: 60_000 } });
	const value = { runtime, service, texts, orbits: start(), directory };
	const setUp = async () => {
		const { homeTaskId } = await value.orbits.command({ type: "create", name: "Inbox", goal: "Look after my inbox and incidents.", lead: { harness: "codex", model: "gpt-6.2" } });
		await vi.waitFor(() => expect(runtime.store.getTask(homeTaskId!).status).toBe("completed"));
		const orbit = runtime.store.orbits.forTask(homeTaskId!)!;
		await runtime.mcp({ type: "save", connection: { id: randomUUID(), name: "Mail", orbitId: orbit.id, enabled: true, transport: "http", url: "https://mail.example/mcp" } });
		return { orbit, tools: () => runtime.threadTools(orbit.homeTaskId).orbit! };
	};
	const restart = async (meanwhile: () => Promise<void>) => { await value.orbits.close(); await meanwhile(); value.orbits = start(); };
	const close = async () => { await value.orbits.close(); await runtime.close(); rmSync(directory, { recursive: true, force: true }); };
	return Object.assign(value, { setUp, restart, close });
}

describe("Orbit watches on MCP events", () => {
	it("lists a server's events and refuses ones it can't receive, with why", async () => {
		const value = fixture(); try {
			const { tools } = await value.setUp();
			const offers = (await tools().read()).servers[0].offers!;
			expect(offers.events?.map(event => [event.name, event.delivery])).toEqual([["email.received", ["poll"]], ["incident.created", ["push", "poll"]], ["invoice.paid", ["webhook"]]]);
			expect(offers.events?.[0].arguments).toMatchObject({ properties: { from: { type: "string" } } });
			await expect(tools().watch({ server: "Mail", event: "calendar.changed" })).rejects.toThrow("It offers: email.received, incident.created, invoice.paid");
			await expect(tools().watch({ server: "Mail", event: "invoice.paid" })).rejects.toThrow("a webhook");
			await expect(tools().watch({ server: "Mail", event: "email.received", arguments: { subject: "x" } })).rejects.toThrow("Unknown argument subject");
			expect((await tools().read()).watches).toEqual([]);
		} finally { await value.close(); }
	});

	it("polls an event from now, wakes the Orbit only for what matches, and catches up after a restart", async () => {
		const value = fixture(); try {
			const { orbit, tools } = await value.setUp();
			await value.service.happen("email.received", { from: "old@acme.com", subject: "Before the watch" });
			const watched = await tools().watch({ server: "Mail", event: "email.received", arguments: { from: "*@acme.com" }, note: "Customer mail" });
			expect(watched.watching).toBe("Mail: on email.received (from *@acme.com)");
			// It starts from now, so what came before isn't replayed.
			expect(value.service.polls[0]).toEqual({ name: "email.received", cursor: null });

			await value.service.happen("email.received", { from: "sam@acme.com", subject: "Contract signed" });
			await value.service.happen("email.received", { from: "spam@else.com", subject: "Win big" });
			await vi.waitFor(() => expect(value.texts.some(text => text.includes("Mail: email.received at") && text.includes("Contract signed"))).toBe(true));
			expect(value.texts.some(text => text.includes("Before the watch") || text.includes("Win big"))).toBe(false);
			await vi.waitFor(() => expect(value.runtime.store.orbits.get(orbit.id).watches?.[0].cursor).toBe("3"));

			// Closed while mail arrives: on the next start it picks up from where it got to.
			const before = value.texts.length;
			await value.restart(() => value.service.happen("email.received", { from: "kim@acme.com", subject: "Invoice question" }));
			await vi.waitFor(() => expect(value.texts.slice(before).some(text => text.includes("Invoice question"))).toBe(true));
			expect(value.service.polls.at(-1)?.cursor).not.toBeNull();
		} finally { await value.close(); }
	});

	it("streams an event the server can push, and shows why when the server stops it", async () => {
		const value = fixture(); try {
			const { tools } = await value.setUp();
			const watched = await tools().watch({ server: "Mail", event: "incident.created", arguments: { severity: "P1" } });
			expect(value.service.streams.size).toBe(1);
			await value.service.happen("incident.created", { severity: "P2", title: "Slow page" });
			await value.service.happen("incident.created", { severity: "P1", title: "Checkout down" });
			await vi.waitFor(() => expect(value.texts.some(text => text.includes("Checkout down"))).toBe(true));
			expect(value.texts.some(text => text.includes("Slow page"))).toBe(false);
			expect(value.service.polls).toEqual([]);

			// A server that ends the stream for good (access revoked) leaves the reason on the watch, and isn't retried.
			await [...value.service.streams][0].end("notifications/events/terminated", { error: { code: -32024, message: "Forbidden", data: { reason: "Access revoked" } } });
			await vi.waitFor(async () => expect((await tools().read()).watches.find(watch => watch.id === watched.id)?.problem).toBe("Mail stopped sending incident.created: Forbidden, Access revoked."));
			await new Promise(resolve => setTimeout(resolve, 100));
			expect(value.service.streams.size).toBe(0);
		} finally { await value.close(); }
	});

	it("opens a stream again from its cursor when the server ends it", async () => {
		const value = fixture(); try {
			const { tools } = await value.setUp();
			await tools().watch({ server: "Mail", event: "incident.created" });
			await [...value.service.streams][0].end("notifications/events/heartbeat", { cursor: "0" });
			await vi.waitFor(() => expect(value.service.streams.size).toBe(1));
			await value.service.happen("incident.created", { severity: "P2", title: "After the reopen" });
			await vi.waitFor(() => expect(value.texts.some(text => text.includes("After the reopen"))).toBe(true));
		} finally { await value.close(); }
	});

	it("says what an event watch is in words", () => {
		expect(watchLabel({ connectionId: "c", kind: "event", name: "incident.created" }, "Pager")).toBe("Pager: on incident.created");
		expect(watchLabel({ connectionId: "c", kind: "event", name: "email.received", arguments: { from: "*@acme.com", unread: true } }, "Mail")).toBe("Mail: on email.received (from *@acme.com, unread true)");
	});
});

describe("An Orbit's webhook address", () => {
	it("needs Connect, wakes the Orbit with what was sent, and stops taking webhooks once removed or archived", async () => {
		const value = fixture(); try {
			const { orbit } = await value.setUp();
			await expect(value.orbits.command({ type: "inbox-create", id: orbit.id })).rejects.toThrow("Phaseo Connect");
			let unavailable: string | undefined = "Turn on Phaseo Connect in Settings → Remote access.";
			const changed = vi.fn();
			value.orbits.inboxHost = { url: token => `https://connect.example/v1/inbox/desk/${token}`, unavailable: () => unavailable, changed };
			await expect(value.orbits.command({ type: "inbox-create", id: orbit.id })).rejects.toThrow("Turn on Phaseo Connect");
			unavailable = undefined;
			await value.orbits.command({ type: "inbox-create", id: orbit.id });
			const inbox = value.runtime.store.orbits.get(orbit.id).inbox!;
			expect(inbox.token).toMatch(/^[A-Za-z0-9_-]{43}$/);
			expect(value.orbits.list()[0].inboxUrl).toBe(`https://connect.example/v1/inbox/desk/${inbox.token}`);
			expect(value.orbits.inboxes()).toEqual([{ inboxId: inbox.id, tokenHash: createHash("sha256").update(inbox.token).digest("hex") }]);
			expect(changed).toHaveBeenCalledTimes(1);

			const before = value.texts.length;
			expect(value.orbits.deliverInbox({ inboxId: inbox.id, receivedAt: Date.parse("2026-12-09T12:00:00Z"), headers: { "x-github-event": "issues" }, body: '{"action":"opened","title":"Checkout broken"}' })).toBe(true);
			await vi.waitFor(() => expect(value.texts.slice(before).some(text => text.includes("from your webhook address") && text.includes("A webhook (GitHub issues) at 2026-12-09T12:00:00.000Z") && text.includes("Checkout broken"))).toBe(true));
			expect(value.runtime.store.orbits.get(orbit.id).inbox?.lastAt).toBe("2026-12-09T12:00:00.000Z");

			await value.orbits.command({ type: "archive", id: orbit.id });
			expect(value.orbits.inboxes()).toEqual([]);
			await value.orbits.command({ type: "unarchive", id: orbit.id });
			await value.orbits.command({ type: "inbox-remove", id: orbit.id });
			expect(value.orbits.inboxes()).toEqual([]);
			expect(changed).toHaveBeenCalledTimes(4);
			// A delivery for an address that's gone is taken and dropped, so the relay stops sending it.
			expect(value.orbits.deliverInbox({ inboxId: inbox.id, receivedAt: 0, headers: {}, body: "{}" })).toBe(true);
		} finally { await value.close(); }
	});
});
