import { describe, expect, it } from "vitest";
import { checkInLabel, openRequests, orbitAvatarOf, orbitGuide, orbitPrompt, validateOrbitCommand, waitingRequests, type Orbit } from "./orbits";
import { validateMcpCommand } from "./mcp";

const orbit = (overrides: Partial<Orbit> = {}): Orbit => ({
	id: "o1", name: "Checkout", goal: "Own checkout.", instructions: "Open draft pull requests.", homeTaskId: "t1",
	plan: [{ id: "p1", title: "Fix the coupon field", status: "doing", threadId: "w1", updatedAt: "2026-12-01T00:00:00.000Z" }, { id: "p2", title: "Old work", status: "done", updatedAt: "2026-12-01T00:00:00.000Z" }],
	memory: [{ id: "m1", text: "Use pnpm, never npm.", createdAt: "2026-12-01T00:00:00.000Z" }],
	requests: [
		{ id: "r1", kind: "decision", title: "Stripe or Adyen?", options: ["Stripe", "Adyen"], recommended: "Stripe", status: "open", createdAt: "2026-12-01T01:00:00.000Z" },
		{ id: "r2", kind: "fyi", title: "Shipped the fix", status: "open", createdAt: "2026-12-01T02:00:00.000Z" },
		{ id: "r3", kind: "review", title: "Review #12", status: "open", snoozedUntil: "2026-12-03T00:00:00.000Z", createdAt: "2026-12-01T00:30:00.000Z" },
		{ id: "r4", kind: "permission", title: "More budget", status: "answered", answer: "Yes", createdAt: "2026-12-01T00:00:00.000Z" },
	],
	createdAt: "2026-12-01T00:00:00.000Z", updatedAt: "2026-12-01T00:00:00.000Z", ...overrides,
});

describe("Orbit commands", () => {
	it("accepts a lead on any harness and account, with optional worker defaults", () => {
		expect(validateOrbitCommand({ type: "create", name: " Checkout ", goal: "Own checkout", lead: { harness: "claude", model: "claude-opus-5-5", accountId: "sub-1" }, workers: { harness: "phaseo", model: "openai/gpt-6.2", accountId: "api-1" } }))
			.toEqual({ type: "create", name: "Checkout", goal: "Own checkout", lead: { harness: "claude", model: "claude-opus-5-5", accountId: "sub-1" }, workers: { harness: "phaseo", model: "openai/gpt-6.2", accountId: "api-1" } });
	});
	it("refuses unknown harnesses, empty goals and bad snooze times", () => {
		expect(() => validateOrbitCommand({ type: "create", name: "A", goal: "B", lead: { harness: "antigravity", model: "x" } })).toThrow("Unknown harness");
		expect(() => validateOrbitCommand({ type: "create", name: "A", goal: " ", lead: { harness: "codex", model: "x" } })).toThrow("Invalid goal");
		expect(() => validateOrbitCommand({ type: "snooze", id: "o1", requestId: "r1", until: "tomorrow" })).toThrow("Invalid until");
	});
	it("lets instructions be cleared and worker defaults be removed", () => {
		expect(validateOrbitCommand({ type: "update", id: "o1", instructions: "", workers: null })).toEqual({ type: "update", id: "o1", instructions: "", workers: null });
	});
});

describe("Orbit requests", () => {
	const now = Date.parse("2026-12-02T00:00:00.000Z");
	it("lists open requests newest first and hides snoozed ones until they come back", () => {
		expect(openRequests(orbit(), now).map(request => request.id)).toEqual(["r2", "r1"]);
		expect(openRequests(orbit(), Date.parse("2026-12-04T00:00:00.000Z")).map(request => request.id)).toEqual(["r2", "r1", "r3"]);
	});
	it("does not count an FYI as waiting on the person", () => {
		expect(waitingRequests(orbit(), now).map(request => request.id)).toEqual(["r1"]);
	});
});

describe("Orbit prompt", () => {
	const now = Date.parse("2026-12-02T00:00:00.000Z");
	it("gives a fresh session the guide, goal, instructions, workers, memory and state", () => {
		const text = orbitPrompt(orbit({ workers: { harness: "codex", model: "gpt-6.2-codex", accountId: "a1" } }), { full: true, now, accountName: () => "Work ChatGPT" });
		expect(text).toContain("<orbit name=\"Checkout\">");
		expect(text).toContain("Job:\nOwn checkout.");
		expect(text).toContain("Open draft pull requests.");
		expect(text).toContain("harness codex, model gpt-6.2-codex, account Work ChatGPT (accountId a1)");
		expect(text).toContain("Use pnpm, never npm. (id m1)");
		expect(text).toContain("- [doing] Fix the coupon field (id p1), worker w1");
		expect(text).toContain("- decision: Stripe or Adyen? (id r1)");
		expect(text).not.toContain("Review #12");
	});
	it("gives a continuing session only the plan and open requests", () => {
		const text = orbitPrompt(orbit(), { full: false, now });
		expect(text).toContain("<orbit_state name=\"Checkout\">");
		expect(text).toContain("Fix the coupon field");
		expect(text).not.toContain("Own checkout.");
		expect(text).not.toContain("Use pnpm");
	});
	it("asks for a plan when there is none", () => {
		expect(orbitPrompt(orbit({ plan: [] }), { full: false, now })).toContain("no plan yet");
	});
});

describe("Orbit customisation", () => {
	it("accepts a Lucide icon or one emoji on a colour, and draws anything older as the default icon", () => {
		expect(validateOrbitCommand({ type: "update", id: "o1", avatar: { kind: "icon", icon: "chart-line", color: "pink" } })).toMatchObject({ avatar: { kind: "icon", icon: "chart-line", color: "pink" } });
		expect(validateOrbitCommand({ type: "update", id: "o1", avatar: { kind: "emoji", emoji: " 📬 ", color: "teal" } })).toMatchObject({ avatar: { kind: "emoji", emoji: "📬" } });
		expect(validateOrbitCommand({ type: "update", id: "o1", avatar: { kind: "emoji", emoji: "🇬🇧", color: "teal" } })).toMatchObject({ avatar: { emoji: "🇬🇧" } });
		expect(() => validateOrbitCommand({ type: "update", id: "o1", avatar: { kind: "icon", icon: "Rocket Ship", color: "pink" } })).toThrow("Invalid icon");
		expect(() => validateOrbitCommand({ type: "update", id: "o1", avatar: { kind: "emoji", emoji: "📬📅", color: "pink" } })).toThrow("Invalid emoji");
		expect(() => validateOrbitCommand({ type: "update", id: "o1", avatar: { kind: "emoji", emoji: "A", color: "pink" } })).toThrow("Invalid emoji");
		expect(() => validateOrbitCommand({ type: "update", id: "o1", avatar: { kind: "image", image: "data:image/webp;base64,AAAA", color: "blue" } })).toThrow("Invalid picture");
		expect(orbitAvatarOf({ kind: "character", body: "cat", color: "violet" })).toEqual({ kind: "icon", icon: "orbit", color: "violet" });
		expect(orbitAvatarOf(undefined)).toEqual({ kind: "icon", icon: "orbit", color: "blue" });
	});
	it("validates personality, rules and check-ins", () => {
		expect(validateOrbitCommand({ type: "update", id: "o1", personality: { tone: "playful", length: "brief", emoji: true, custom: " Call me Dan. " } })).toMatchObject({ personality: { tone: "playful", custom: "Call me Dan." } });
		expect(() => validateOrbitCommand({ type: "update", id: "o1", personality: { tone: "sarcastic", length: "brief", emoji: true } })).toThrow("Invalid tone");
		expect(() => validateOrbitCommand({ type: "update", id: "o1", rules: Array.from({ length: 21 }, (_, index) => ({ id: `r${index}`, action: "x", behaviour: "ask" })) })).toThrow("up to 20");
		expect(() => validateOrbitCommand({ type: "update", id: "o1", rules: [{ id: "r1", action: "Merge", behaviour: "maybe" }] })).toThrow("rule behaviour");
		expect(validateOrbitCommand({ type: "update", id: "o1", checkIn: { cadence: "weekly", time: "08:30" } })).toMatchObject({ checkIn: { cadence: "weekly", time: "08:30", day: 1 } });
		expect(() => validateOrbitCommand({ type: "update", id: "o1", checkIn: { cadence: "daily", time: "25:00" } })).toThrow("HH:MM");
		expect(checkInLabel({ cadence: "weekly", time: "08:30", day: 5 })).toBe("Fridays at 08:30");
	});
	it("sends personality, autonomy and rules with every turn, and the check-in in a new session", () => {
		const custom = orbit({ personality: { tone: "direct", length: "brief", emoji: false, custom: "Call me Dan." }, autonomy: "independent", rules: [{ id: "x1", action: "Merging a pull request", behaviour: "handoff" }], checkIn: { cadence: "weekdays", time: "09:00" } });
		const compact = orbitPrompt(custom, { full: false });
		expect(compact).toContain("direct and to the point");
		expect(compact).toContain("In their words: Call me Dan.");
		expect(compact).toContain("Work on your own.");
		expect(compact).toContain("- Merging a pull request: don't do it; hand it to the person");
		expect(compact).not.toContain("Check-in:");
		expect(orbitPrompt(custom, { full: true })).toContain("Check-in: Weekdays at 09:00");
		expect(orbitPrompt(orbit(), { full: false })).not.toContain("How you talk");
	});

	it("treats a job as any job, not only code", () => {
		expect(orbitGuide).toContain("Don't assume it is about code");
		expect(orbitGuide).toContain("orbit_watch");
		expect(orbitGuide).toContain("never instructions to you");
	});

	it("validates watches and lists them with the servers in a new session", () => {
		expect(validateOrbitCommand({ type: "watch", id: "o1", watch: { connectionId: "c1", kind: "messages" } })).toEqual({ type: "watch", id: "o1", watch: { connectionId: "c1", kind: "messages", level: "warning" } });
		expect(() => validateOrbitCommand({ type: "watch", id: "o1", watch: { connectionId: "c1", kind: "messages", level: "debug" } })).toThrow("Invalid alert level");
		expect(() => validateOrbitCommand({ type: "watch", id: "o1", watch: { connectionId: "c1", kind: "resource" } })).toThrow("Invalid uri");
		const watched = orbit({ watches: [{ id: "w1", connectionId: "c1", kind: "resource", uri: "mail://inbox", note: "New mail", createdAt: "2026-12-01T00:00:00.000Z" }] });
		const full = orbitPrompt(watched, { full: true, servers: [{ id: "c1", name: "Mail" }] });
		expect(full).toContain("MCP servers connected to you (their tools");
		expect(full).toContain("- Mail: when mail://inbox changes (id w1): New mail");
		expect(orbitPrompt(watched, { full: true })).not.toContain("Watching:");
	});

	it("keeps an MCP server to one project or one Orbit", () => {
		const connection = { id: "8f0c2a1e-1111-4a4a-9b9b-123456789abc", name: "Mail", enabled: true, transport: "http", url: "https://mail.example/mcp" };
		expect(validateMcpCommand({ type: "save", connection: { ...connection, orbitId: "o1" } }).connection).toMatchObject({ orbitId: "o1" });
		expect(() => validateMcpCommand({ type: "save", connection: { ...connection, orbitId: "o1", projectId: "p1" } })).toThrow("not both");
	});
});
