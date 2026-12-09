import fs from "node:fs";
import path from "node:path";
import { showsTabBar, sidebarMove, tabOf } from "@/components/shell/navigation";
import { cleanTabs, DEFAULT_TABS, moveTab, tabsOf, tabsStore, toggleTab } from "@/components/shell/tabs";
import { DesktopClient, type ClientEvent } from "@/features/desktops/client";
import { FakeDesktop } from "@/features/desktops/fakeDesktop";
import { pairDesktop } from "@/features/desktops/pairing";
import type { PhoneOrbit } from "@/features/desktops/protocol";
import { chooseTransport } from "@/features/desktops/reach";
import { createOrbit } from "./hooks";
import { codeThreads, colorName, iconComponentName, needsYou, newOrbitHref, orbitHref, orbitStatusLine, quickAnswers, shownPicture, snoozeChoices } from "./orbitModel";

const APP = path.resolve(__dirname, "../../../app");
const orbit = (change: Partial<PhoneOrbit> = {}): PhoneOrbit => ({ id: "o1", name: "Postie", picture: { kind: "emoji", emoji: "📬", color: "#2f7cf6" }, status: "waiting", job: "Look after my inbox", chatId: "c1", plan: { done: 0, total: 0 }, requests: [], updatedAt: "2026-12-08T09:00:00.000Z", ...change });

// Imports run before this file's own lines, so the stored values live inside the mock.
jest.mock("@/lib/storage", () => {
  const saved = new Map<string, string>();
  return { saved, kv: { getItem: jest.fn(async (key: string) => saved.get(key) ?? null), setItem: jest.fn(async (key: string, value: string) => { saved.set(key, value); }) } };
});
const mockSaved = (jest.requireMock("@/lib/storage") as { saved: Map<string, string> }).saved;

describe("the tab bar", () => {
  const homes = tabsOf(DEFAULT_TABS).map((tab) => tab.href);

  it("shows on the launch screen and each shown tab's home when signed in, and steps aside inside a chat, thread or Orbit", () => {
    expect(tabsOf(DEFAULT_TABS).map((tab) => tab.label)).toEqual(["Chat", "Code", "Orbits", "Models"]);
    for (const path of ["/", "/chat", "/chat/new", "/code", "/orbits", "/models"]) expect([path, showsTabBar(path, true, homes)]).toEqual([path, true]);
    for (const path of ["/chat/abc", "/code/desk/chat", "/orbits/desk/o1", "/models/openai/gpt-6", "/account", "/providers"]) expect([path, showsTabBar(path, true, homes)]).toEqual([path, false]);
    expect(showsTabBar("/models", false, homes)).toBe(false);
    expect([tabOf("/", homes), tabOf("/orbits/desk/o1", homes), tabOf("/account", homes)]).toEqual(["/chat", "/orbits", null]);
    // Usage is a tab of its own when shown, though it lives in Account.
    const withUsage = tabsOf(["chat", "usage"]).map((tab) => tab.href);
    expect([showsTabBar("/account/usage", true, withUsage), tabOf("/account/usage", withUsage), tabOf("/account", withUsage)]).toEqual([true, "/account/usage", null]);
  });

  it("lets the person choose two to five tabs and their order, and keeps a stored choice safe", () => {
    expect(toggleTab(DEFAULT_TABS, "providers")).toEqual(["chat", "code", "orbits", "models", "providers"]);
    expect(toggleTab(["chat", "code", "orbits", "models", "providers"], "usage")).toEqual(["chat", "code", "orbits", "models", "providers"]);
    expect(toggleTab(["chat", "models"], "chat")).toEqual(["chat", "models"]);
    expect(toggleTab(DEFAULT_TABS, "code")).toEqual(["chat", "orbits", "models"]);
    expect(moveTab(DEFAULT_TABS, "orbits", -1)).toEqual(["chat", "orbits", "code", "models"]);
    expect(moveTab(DEFAULT_TABS, "chat", -1)).toEqual([...DEFAULT_TABS]);
    expect(cleanTabs(["orbits", "orbits", "nope", "chat"])).toEqual(["orbits", "chat"]);
    expect(cleanTabs(["chat"])).toEqual([...DEFAULT_TABS]);
    expect(cleanTabs("chat")).toEqual([...DEFAULT_TABS]);
  });

  it("saves the choice on the phone", async () => {
    tabsStore.set(["orbits", "chat"]);
    await Promise.resolve();
    expect(JSON.parse(mockSaved.get("phaseo.tabs")!)).toEqual(["orbits", "chat"]);
    tabsStore.set([...DEFAULT_TABS]);
  });

  it("opens Orbits like any section, and has a screen for it and for an Orbit", () => {
    expect(sidebarMove("/chat", "/orbits", true)).toBe("push");
    expect(sidebarMove("/models", "/orbits", true)).toBe("switch");
    expect(sidebarMove("/orbits", "/chat", true)).toBe("back");
    expect(fs.existsSync(path.join(APP, "(app)", "orbits", "index.tsx"))).toBe(true);
    expect(fs.existsSync(path.join(APP, "(app)", "orbits", "[desktopId]", "[orbitId].tsx"))).toBe(true);
    expect(orbitHref("desk 1", "o/1")).toBe("/orbits/desk%201/o%2F1");
  });
});

describe("Orbits on the phone", () => {
  it("answers a request in one tap, as the desktop's card does", () => {
    const base = { id: "r", title: "?", createdAt: "" };
    expect(quickAnswers({ ...base, kind: "decision", options: ["Pay now", "Next week"], recommended: "Next week" })).toEqual([{ label: "Pay now", answer: "Pay now", primary: false }, { label: "Next week", answer: "Next week", primary: true }]);
    expect(quickAnswers({ ...base, kind: "review" })).toEqual([{ label: "Approve", answer: "Approved.", primary: true }]);
    expect(quickAnswers({ ...base, kind: "permission" }).map((answer) => answer.label)).toEqual(["Allow", "Don't allow"]);
    expect(quickAnswers({ ...base, kind: "fyi" })).toEqual([]);
  });

  it("says what each Orbit is doing, and lists what needs you oldest first", () => {
    expect(orbitStatusLine(orbit({ status: "paused" }))).toBe("Paused");
    expect(orbitStatusLine(orbit({ status: "working", plan: { done: 1, total: 2, current: "Reply to Dana" } }))).toBe("Working on Reply to Dana");
    expect(orbitStatusLine(orbit({ plan: { done: 1, total: 3 } }))).toBe("1 of 3 done");
    expect(orbitStatusLine(orbit({ job: "" }))).toBe("No job yet. Tell it one in its chat.");
    const later = { id: "b", kind: "fyi" as const, title: "B", createdAt: "2026-12-08T10:00:00.000Z" }, earlier = { id: "a", kind: "fyi" as const, title: "A", createdAt: "2026-12-08T09:00:00.000Z" };
    expect(orbitStatusLine(orbit({ status: "needs-you", requests: [later, earlier] }))).toBe("Needs you: 2 requests");
    expect(needsYou([orbit({ requests: [later] }), orbit({ id: "o2", requests: [earlier] })]).map((item) => item.request.id)).toEqual(["a", "b"]);
  });

  it("offers snoozes that make sense for the time of day, and names icons as Lucide exports them", () => {
    const morning = new Date(2026, 11, 8, 10, 0); // a Tuesday
    expect(snoozeChoices(morning).map((choice) => choice.label)).toEqual(["In an hour", "This evening", "Tomorrow morning", "Next week"]);
    expect(new Date(snoozeChoices(morning)[3]!.until).getDay()).toBe(1);
    expect(snoozeChoices(new Date(2026, 11, 8, 20, 0)).map((choice) => choice.label)).toEqual(["In an hour", "Tomorrow morning", "Next week"]);
    expect([iconComponentName("shopping-cart"), iconComponentName("dice-5"), iconComponentName("building-2")]).toEqual(["ShoppingCart", "Dice5", "Building2"]);
  });

  it("lists a computer's Orbits and answers one of its requests", async () => {
    const desktop = new FakeDesktop();
    desktop.protocol = 9;
    const saved = await pairDesktop(desktop.pairingLink(), { fetch: desktop.fetch, openSocket: desktop.openSocket, deviceName: "Pixel 9", probeMs: 20, relayTimeoutMs: 1000 });
    const client = new DesktopClient({ deviceId: saved.deviceId, appVersion: "0.1.0", choose: () => chooseTransport(saved, { fetch: desktop.fetch, openSocket: desktop.openSocket, probeMs: 20 }), backoffMs: () => 5, requestTimeoutMs: 60_000 });
    const ready = new Promise<void>((resolve) => { const stop = client.on((event: ClientEvent) => { if (event.type === "connected") { stop(); resolve(); } }); });
    client.start();
    await ready;
    try {
      const { orbits } = await client.request("list_orbits", {});
      expect(orbits.map((item) => [item.name, item.status, item.requests.length])).toEqual([["Postie", "needs-you", 1], ["Builder", "working", 0]]);
      const { orbit: answered } = await client.request("orbit_action", { orbitId: "o1", action: "answer", requestId: "r1", answer: "Pay now" });
      expect(answered).toMatchObject({ status: "waiting", requests: [] });
      expect(desktop.orbitActions).toEqual([{ orbitId: "o1", action: "answer", requestId: "r1", answer: "Pay now" }]);
    } finally { client.stop(); }
  });
  it("makes an Orbit and changes its setup from the phone (protocol 11)", async () => {
    const desktop = new FakeDesktop();
    desktop.protocol = 11;
    const saved = await pairDesktop(desktop.pairingLink(), { fetch: desktop.fetch, openSocket: desktop.openSocket, deviceName: "Pixel 9", probeMs: 20, relayTimeoutMs: 1000 });
    const client = new DesktopClient({ deviceId: saved.deviceId, appVersion: "0.1.0", choose: () => chooseTransport(saved, { fetch: desktop.fetch, openSocket: desktop.openSocket, probeMs: 20 }), backoffMs: () => 5, requestTimeoutMs: 60_000 });
    const ready = new Promise<void>((resolve) => { const stop = client.on((event: ClientEvent) => { if (event.type === "connected") { stop(); resolve(); } }); });
    client.start();
    await ready;
    try {
      const made = await createOrbit(client, { name: "Scout", picture: { kind: "emoji", emoji: "🔭", color: "teal" }, job: "Watch the competition" });
      expect(made).toMatchObject({ name: "Scout", job: "Watch the competition", picture: { kind: "emoji", emoji: "🔭", color: shownPicture({ kind: "emoji", emoji: "🔭", color: "teal" }).color } });
      expect(desktop.createdOrbits).toEqual([{ name: "Scout", picture: { kind: "emoji", emoji: "🔭", color: "teal" }, job: "Watch the competition" }]);

      const { orbit } = await client.request("read_orbit", { orbitId: "o1" });
      expect(orbit).toMatchObject({ instructions: "Be brief.", memory: [{ id: "m1" }], watches: [{ id: "w1" }], webhook: { url: expect.stringContaining("/v1/inbox/") } });
      const { orbit: changed } = await client.request("update_orbit", { orbitId: "o1", instructions: "Be very brief.", notify: false });
      expect(changed).toMatchObject({ instructions: "Be very brief.", notify: false });
      await client.request("orbit_action", { orbitId: "o1", action: "forget", memoryId: "m1" });
      await client.request("orbit_action", { orbitId: "o1", action: "unwatch", watchId: "w1" });
      expect((await client.request("read_orbit", { orbitId: "o1" })).orbit).toMatchObject({ memory: [], watches: [] });
    } finally { client.stop(); }
  });

  it("keeps an Orbit's chat out of Code's threads, and draws a picked picture in the computer's colours", () => {
    expect(codeThreads([{ id: "a" }, { id: "b", orbitId: "o1" }]).map((chat) => chat.id)).toEqual(["a"]);
    expect(shownPicture({ kind: "emoji", emoji: "📬", color: "blue" })).toEqual({ kind: "emoji", emoji: "📬", color: "#2f7cf6" });
    expect(colorName("#1a9e9e")).toBe("teal");
    expect(fs.existsSync(path.join(APP, "(app)", "orbits", "[desktopId]", "new.tsx"))).toBe(true);
    expect(newOrbitHref("desk 1")).toBe("/orbits/desk%201/new");
  });
});
