import { chatDraft, sendChatDraft, setChatDraft } from "./chatDraft";
import { applyEntries, chatItems, firstMessageId, mergeChat, mergeDetail, sortChats } from "./chatState";
import { DesktopClient, DesktopRequestError, type ClientEvent, type ConnectionState } from "./client";
import { FakeDesktop } from "./fakeDesktop";
import { makesChanges } from "./git/gitState";
import { newThreadModel, threadModelLabel } from "./newThread";
import { pairDesktop } from "./pairing";
import { phoneProtocolVersion, type PhoneChat, type PhoneEntry } from "./protocol";
import { chooseTransport, type SavedDesktop } from "./reach";
import { usesTerminals } from "./terminal/terminalState";

/** A clock the test drives: retries and timeouts run only when the test says so. */
function manualClock() {
  const tasks: { run: () => void; ms: number }[] = [];
  return {
    schedule: (run: () => void, ms: number) => {
      const task = { run, ms };
      tasks.push(task);
      return () => { const index = tasks.indexOf(task); if (index >= 0) tasks.splice(index, 1); };
    },
    /** Runs the waits of exactly `ms` (the retries; request timeouts use another length). */
    run(ms: number) { for (const task of tasks.filter((entry) => entry.ms === ms)) { tasks.splice(tasks.indexOf(task), 1); task.run(); } },
  };
}

const RETRY_MS = 5;

function stateReached(client: DesktopClient, status: ConnectionState["status"]) {
  return new Promise<ConnectionState>((resolve) => {
    const check = () => { const state = client.state.get(); if (state.status === status) { stop(); resolve(state); } };
    const stop = client.state.subscribe(check);
    check();
  });
}

function nextEvent<T extends ClientEvent["type"]>(client: DesktopClient, type: T) {
  return new Promise<Extract<ClientEvent, { type: T }>>((resolve) => {
    const stop = client.on((event) => { if (event.type === type) { stop(); resolve(event as Extract<ClientEvent, { type: T }>); } });
  });
}

const deps = (desktop: FakeDesktop) => ({ fetch: desktop.fetch, openSocket: desktop.openSocket, deviceName: "Pixel 9", probeMs: 20, relayTimeoutMs: 1000 });

function clientFor(desktop: FakeDesktop, saved: SavedDesktop, clock = manualClock()) {
  const client = new DesktopClient({
    deviceId: saved.deviceId,
    appVersion: "0.1.0",
    choose: () => chooseTransport(saved, { fetch: desktop.fetch, openSocket: desktop.openSocket, probeMs: 20 }),
    backoffMs: () => RETRY_MS,
    schedule: clock.schedule,
    requestTimeoutMs: 60_000,
  });
  return { client, clock };
}

describe("pairing", () => {
  test("pairs directly when the desktop's address answers", async () => {
    const desktop = new FakeDesktop();
    const saved = await pairDesktop(desktop.pairingLink({ connect: true }), deps(desktop));
    expect(saved).toMatchObject({ desktopId: "desk-1", desktopName: "Studio PC", deviceId: "dev-1", deviceName: "Pixel 9", direct: [desktop.directUrl], desktopPublicKey: desktop.keys.publicKey, connect: { relayUrl: desktop.relayUrl } });
    expect(saved).not.toHaveProperty("deviceToken");
    expect(saved.relayToken).toBe(desktop.devices[0]!.relayToken);
    // POST /pair went sealed both ways over the plain http:// address.
    const wire = desktop.directWire.join("\n");
    expect(wire).not.toContain(desktop.pairingCode);
    expect(wire).not.toContain(saved.relayToken);
    expect(wire).not.toContain("Pixel 9");
    // The desktop knows this phone by the key it sent.
    expect(desktop.devices[0]!.publicKey).toBe(saved.publicKey);
    expect(desktop.socketUrls).toEqual([]);
  });

  test("pairs over Phaseo Connect when no address answers, sending only envelopes", async () => {
    const desktop = new FakeDesktop();
    desktop.reachable = false;
    const saved = await pairDesktop(desktop.pairingLink({ connect: true }), deps(desktop));
    expect(saved.deviceId).toBe("dev-1");
    expect(desktop.relayed).toHaveLength(1);
    expect(desktop.relayed[0]).toMatchObject({ to: "desktop", senderPublicKey: saved.publicKey });
    expect(JSON.stringify(desktop.relayed[0])).not.toContain(desktop.pairingCode);
  });

  test("says what to do when the desktop can't be reached and has no Connect", async () => {
    const desktop = new FakeDesktop();
    desktop.reachable = false;
    await expect(pairDesktop(desktop.pairingLink(), deps(desktop))).rejects.toThrow("Couldn't reach Studio PC");
  });

  test("refuses a damaged link", async () => {
    const desktop = new FakeDesktop();
    await expect(pairDesktop("phaseo://pair?p=not-a-payload", deps(desktop))).rejects.toThrow("damaged");
  });
});

describe.each(["direct", "connect"] as const)("over %s", (via) => {
  async function connected() {
    const desktop = new FakeDesktop();
    const saved = await pairDesktop(desktop.pairingLink({ connect: true }), deps(desktop));
    if (via === "connect") desktop.reachable = false;
    const { client, clock } = clientFor(desktop, saved);
    const ready = nextEvent(client, "connected");
    client.start();
    expect(await ready).toEqual({ type: "connected", via, reconnect: false });
    return { desktop, client, clock, saved };
  }

  test("lists the computer's projects and hears when they change", async () => {
    const { desktop, client } = await connected();
    expect(desktop.received[0]).toMatchObject({ type: "hello", protocol: phoneProtocolVersion });
    const { projects } = await client.request("list_projects", {});
    expect(projects.map((project) => project.id)).toEqual(["p2", "p1", "p3", "w1"]);
    const changed = nextEvent(client, "projects_changed");
    desktop.emit({ type: "projects_changed", projects: [{ id: "p1", name: "Phaseo", repository: true }] });
    expect((await changed).projects).toEqual([{ id: "p1", name: "Phaseo", repository: true }]);
    client.stop();
  });

  test("reads a thread's changes while the computer allows it, and stops the moment it's switched off there", async () => {
    const { desktop, client } = await connected();
    const diff = await client.request("read_diff", { chatId: "c1", scope: "uncommitted" });
    expect(diff.files.map((file) => [file.path, file.additions, file.deletions])).toEqual([["src/usage.ts", 2, 1]]);
    expect(desktop.received.at(-1)).toMatchObject({ type: "read_diff", chatId: "c1", scope: "uncommitted" });
    const access = nextEvent(client, "access");
    desktop.capabilities = [];
    desktop.emit({ type: "access", capabilities: [] });
    await access;
    expect(client.state.get()).toMatchObject({ status: "connected", capabilities: [] });
    await expect(client.request("git_status", { projectId: "p1" })).rejects.toMatchObject({ code: "forbidden", message: "Allow this on the computer: Settings → Remote access." });
    client.stop();
  });

  test("commits and pushes only with Make changes, with git's own reason when a push can't go", async () => {
    const { desktop, client } = await connected();
    await expect(client.request("git_action", { projectId: "p1", action: "commit", message: "Fix the usage total", all: true })).rejects.toMatchObject({ code: "forbidden" });
    desktop.capabilities = ["code", "changes"];
    const access = nextEvent(client, "access");
    desktop.emit({ type: "access", capabilities: desktop.capabilities });
    await access;
    expect(makesChanges(client.state.get())).toBe(true);
    const after = await client.request("git_action", { projectId: "p1", action: "commit", message: "Fix the usage total", all: true });
    expect(after.files).toEqual([]);
    await expect(client.request("git_action", { projectId: "p1", action: "push" })).rejects.toMatchObject({ code: "rejected", message: "Add a remote before pushing." });
    // A change is never held for a computer that's offline: it would land long after the phone stopped waiting.
    if (via === "connect") expect(desktop.relayed.filter((envelope) => envelope.hold)).toEqual([]);
    client.stop();
  });

  test("uses terminals only with Use terminals, never holds typing in the relay, and refuses typing while offline", async () => {
    const desktop = new FakeDesktop();
    desktop.protocol = 7;
    const saved = await pairDesktop(desktop.pairingLink({ connect: true }), deps(desktop));
    if (via === "connect") desktop.reachable = false;
    const { client } = clientFor(desktop, saved);
    client.start();
    // Off until switched on for this phone: the menu stays hidden and the computer refuses.
    expect(usesTerminals(await stateReached(client, "connected"))).toBe(false);
    await expect(client.request("open_terminal", { chatId: "c1" })).rejects.toMatchObject({ code: "forbidden" });
    desktop.capabilities = ["code", "terminal"];
    const access = nextEvent(client, "access");
    desktop.emit({ type: "access", capabilities: desktop.capabilities });
    await access;
    expect(usesTerminals(client.state.get())).toBe(true);
    const { terminal } = await client.request("open_terminal", { chatId: "c1" });
    desktop.terminalOutput.set(terminal.id, "PS> ");
    expect(await client.request("attach_terminal", { terminalId: terminal.id })).toMatchObject({ output: "PS> ", terminal: { status: "running" } });
    const output = nextEvent(client, "terminal_output");
    desktop.emit({ type: "terminal_output", terminalId: terminal.id, data: "On branch main\r\n" });
    expect(await output).toEqual({ type: "terminal_output", terminalId: terminal.id, data: "On branch main\r\n" });
    await client.request("terminal_input", { terminalId: terminal.id, data: "git status\r" }, { live: true });
    expect(desktop.typed).toEqual([{ terminalId: terminal.id, data: "git status\r" }]);
    if (via === "connect") expect(desktop.relayed.filter((envelope) => envelope.hold)).toEqual([]);
    // Dropped: a key pressed now is refused at once, not kept to type when the computer is back.
    desktop.drop();
    await stateReached(client, "offline");
    await expect(client.request("terminal_input", { terminalId: terminal.id, data: "rm -rf build\r" }, { live: true })).rejects.toMatchObject({ code: "disconnected" });
    desktop.reachable = via === "direct";
    client.retryNow();
    await stateReached(client, "connected");
    expect(desktop.typed).toHaveLength(1);
    client.stop();
  });

  test("hides terminals from a computer before protocol 7, which refuses them", async () => {
    const desktop = new FakeDesktop();
    desktop.capabilities = ["code", "terminal"];
    const saved = await pairDesktop(desktop.pairingLink({ connect: true }), deps(desktop));
    if (via === "connect") desktop.reachable = false;
    const { client } = clientFor(desktop, saved);
    client.start();
    const state = await stateReached(client, "connected");
    expect(state).toMatchObject({ protocol: 6 });
    expect(usesTerminals(state)).toBe(false);
    await expect(client.request("list_terminals", { chatId: "c1" })).rejects.toMatchObject({ code: "invalid_frame" });
    client.stop();
  });

  test("hides git actions from a computer before protocol 6, which refuses them", async () => {
    const desktop = new FakeDesktop();
    desktop.protocol = 5;
    desktop.capabilities = ["code", "changes"];
    const saved = await pairDesktop(desktop.pairingLink({ connect: true }), deps(desktop));
    if (via === "connect") desktop.reachable = false;
    const { client } = clientFor(desktop, saved);
    client.start();
    const state = await stateReached(client, "connected");
    expect(state).toMatchObject({ protocol: 5 });
    expect(makesChanges(state)).toBe(false);
    await expect(client.request("list_branches", { projectId: "p1" })).rejects.toMatchObject({ code: "invalid_frame" });
    client.stop();
  });

  test("speaks protocol 1 with a computer from before projects, which refuses list_projects", async () => {
    const desktop = new FakeDesktop();
    desktop.protocol = 1;
    const saved = await pairDesktop(desktop.pairingLink({ connect: true }), deps(desktop));
    if (via === "connect") desktop.reachable = false;
    const { client } = clientFor(desktop, saved);
    client.start();
    expect(await stateReached(client, "connected")).toMatchObject({ protocol: 1 });
    await expect(client.request("list_projects", {})).rejects.toMatchObject({ code: "invalid_frame" });
    client.stop();
  });

  test("says hello first, then lists and reads chats", async () => {
    const { desktop, client } = await connected();
    expect(desktop.received[0]).toMatchObject({ type: "hello", deviceId: "dev-1", appVersion: "0.1.0" });
    expect(client.state.get()).toEqual({ status: "connected", via, desktopName: "Studio PC", protocol: 6, capabilities: ["code"] });
    const { chats } = await client.request("list_chats", {});
    expect(sortChats(chats).map((chat) => chat.id)).toEqual(["c2", "c1"]);
    const read = await client.request("read_chat", { chatId: "c1" });
    expect(read.entries.map((entry) => entry.id)).toEqual(["m1", "t1", "m2"]);
    expect(read.chat.approvals).toEqual([]);
    client.stop();
  });

  test("sends, steers, answers and stops", async () => {
    const { desktop, client } = await connected();
    await client.request("send", { chatId: "c1", text: "And the tests" });
    await client.request("send", { chatId: "c1", text: "Skip lint", steer: true });
    await client.request("answer_approval", { chatId: "c2", approvalId: "a1", decision: "accept" });
    await client.request("stop", { chatId: "c1" });
    expect(desktop.received.slice(1).map((frame) => frame.type)).toEqual(["send", "send", "answer_approval", "stop"]);
    expect(desktop.received[2]).toMatchObject({ steer: true });
    await expect(client.request("answer_approval", { chatId: "c2", approvalId: "a1", decision: "decline" })).rejects.toMatchObject({ code: "rejected", message: "This approval is no longer pending." });
    if (via === "connect") {
      // The relay holds messages and answers for a desktop that's offline, and nothing else.
      const held = desktop.relayed.filter((frame) => frame.hold === true);
      // hello, two sends, stop and two approval answers went through the relay; hello and stop aren't held.
      expect(held).toHaveLength(4);
      expect(desktop.relayed).toHaveLength(6);
      expect(desktop.relayed.every((frame) => !("text" in frame))).toBe(true);
    }
    client.stop();
  });

  test("settles and undoes a thread, edits its queue, and has only the settle held by the relay", async () => {
    const { desktop, client } = await connected();
    desktop.chats[0]!.queue = [{ id: "q1", text: "Then the docs" }];
    expect((await client.request("update_chat", { chatId: "c1", action: "settle" })).chat).toMatchObject({ id: "c1", settled: true });
    expect((await client.request("update_chat", { chatId: "c1", action: "unsettle" })).chat).not.toHaveProperty("settled");
    await client.request("queue", { chatId: "c1", messageId: "q1", action: "edit", text: "Then the README" });
    await client.request("set_chat", { chatId: "c1", reasoningEffort: "high" });
    expect(desktop.chats[0]).toMatchObject({ queue: [{ id: "q1", text: "Then the README" }], reasoningEffort: "high" });
    await expect(client.request("update_chat", { chatId: "c2", action: "settle" })).resolves.toBeTruthy();
    if (via === "connect") {
      // Organising is the person's explicit choice, so it waits for an offline computer; a queue edit or model change would be stale.
      const types = desktop.relayed.filter((frame) => frame.hold === true).length;
      expect(types).toBe(3);
    }
    client.stop();
  });

  test("lists the archived threads apart from the rest", async () => {
    const { client } = await connected();
    await client.request("update_chat", { chatId: "c1", action: "archive" });
    expect((await client.request("list_chats", {})).chats.map((chat) => chat.id)).toEqual(["c2"]);
    expect((await client.request("list_chats", { archived: true })).chats.map((chat) => chat.id)).toEqual(["c1"]);
    client.stop();
  });

  test("sends no chat text or secret in the clear", async () => {
    const { desktop, client, saved } = await connected();
    client.watch("c1");
    await client.request("read_chat", { chatId: "c1" });
    await client.request("send", { chatId: "c1", text: "Ship the hotfix tonight" });
    const streamed = nextEvent(client, "entries");
    desktop.emit({ type: "entries", chatId: "c1", entries: [{ kind: "message", id: "m9", role: "assistant", text: "Hotfix deployed to staging.", createdAt: "2026-11-01T10:00:00.000Z" }] });
    await streamed;
    const wire = via === "direct" ? desktop.directWire.join("\n") : desktop.relayed.map((frame) => JSON.stringify(frame)).join("\n");
    expect(wire.length).toBeGreaterThan(0);
    for (const text of ["Fix the build", "Fixed.", "Ship the hotfix tonight", "Hotfix deployed", "Studio PC", saved.relayToken, saved.privateKey]) expect(wire).not.toContain(text);
    if (via === "direct") expect(desktop.socketUrls.at(-1)).toEqual({ url: "ws://100.64.0.7:47800/v1/phone", token: undefined });
    client.stop();
  });

  test("starts a new chat", async () => {
    const { client } = await connected();
    const { chat } = await client.request("new_chat", { text: "Plan the release", mode: "plan" });
    expect(chat).toMatchObject({ id: "c3", mode: "plan", status: "running" });
    client.stop();
  });

  test("lists the computer's models and starts a new thread on the one picked", async () => {
    const { desktop, client } = await connected();
    const list = await client.request("list_models", { projectId: "p1" });
    expect(list.selected).toEqual({ model: "gpt-6.1", reasoningEffort: "low" });
    expect(desktop.received.at(-1)).toMatchObject({ type: "list_models", projectId: "p1" });

    const { chat } = await client.request("new_chat", { text: "Ship it", mode: "code", ...newThreadModel(list, { harness: "", model: "gpt-6.1", effort: "high" }) });
    expect(desktop.received.at(-1)).toMatchObject({ type: "new_chat", reasoningEffort: "high" });
    expect(desktop.received.at(-1)).not.toHaveProperty("model");
    expect(chat).toMatchObject({ model: "gpt-6.1" });
    expect(threadModelLabel(await client.request("read_chat", { chatId: chat.id }).then((read) => read.chat), list.models)).toBe("GPT-6.1 · High");

    // A computer refuses an effort the model doesn't offer, and the phone hears why.
    await expect(client.request("new_chat", { text: "x", mode: "code", model: "gpt-6.1-mini", reasoningEffort: "high" })).rejects.toMatchObject({ code: "rejected" });
    client.stop();
  });

  test("lists every agent on a newer computer and starts a thread on another agent's model", async () => {
    const { desktop, client } = await connected();
    desktop.models = {
      ...desktop.models!,
      selected: { harness: "codex", model: "gpt-6.1", reasoningEffort: "low" },
      agents: [
        { harness: "phaseo", name: "Phaseo", source: "phaseo", accountId: "acc", models: [{ id: "anthropic/claude-sonnet-5", name: "Claude Sonnet 5" }] },
        { harness: "codex", name: "Codex", source: "local", models: desktop.models!.models },
      ],
    };
    const list = await client.request("list_models", { mode: "plan" });
    expect(desktop.received.at(-1)).toMatchObject({ type: "list_models", mode: "plan" });
    const { chat } = await client.request("new_chat", { text: "Plan it", mode: "plan", ...newThreadModel(list, { harness: "phaseo", accountId: "acc", model: "anthropic/claude-sonnet-5", effort: null }) });
    expect(desktop.received.at(-1)).toMatchObject({ type: "new_chat", harness: "phaseo", accountId: "acc", model: "anthropic/claude-sonnet-5" });
    expect(chat).toMatchObject({ mode: "plan", model: "anthropic/claude-sonnet-5" });
    client.stop();
  });

  test("leaves the model to a computer from before list_models", async () => {
    const { desktop, client } = await connected();
    desktop.models = null;
    await expect(client.request("list_models", {})).rejects.toMatchObject({ code: "invalid_frame" });
    const { chat } = await client.request("new_chat", { text: "x", mode: "chat", ...newThreadModel(null, { harness: "", model: "gpt-6.1", effort: "high" }) });
    expect(chat.id).toBeTruthy();
    expect(desktop.received.at(-1)).not.toHaveProperty("reasoningEffort");
    client.stop();
  });

  test("streams entries into the open chat and passes on attention", async () => {
    const { desktop, client } = await connected();
    client.watch("c1");
    const read = await client.request("read_chat", { chatId: "c1" });
    let entries = read.entries;
    const streamed = nextEvent(client, "entries");
    const partial: PhoneEntry = { kind: "message", id: "m3", role: "assistant", text: "Run", createdAt: "2026-11-01T10:00:00.000Z" };
    desktop.emit({ type: "entries", chatId: "c1", entries: [partial] });
    entries = applyEntries(entries, (await streamed).entries);
    const more = nextEvent(client, "entries");
    desktop.emit({ type: "entries", chatId: "c1", entries: [{ ...partial, text: "Running the tests now." }, { kind: "activity", id: "t2", type: "tool", title: "pnpm test", text: "", status: "running" }] });
    entries = applyEntries(entries, (await more).entries);
    expect(entries.map((entry) => entry.id)).toEqual(["m1", "t1", "m2", "m3", "t2"]);
    expect(entries[3]).toMatchObject({ text: "Running the tests now." });
    const attention = nextEvent(client, "attention");
    desktop.emit({ type: "attention", chatId: "c1", kind: "approval", summary: "Wants to run pnpm test" });
    expect(await attention).toEqual({ type: "attention", chatId: "c1", kind: "approval", summary: "Wants to run pnpm test" });
    expect(desktop.received.find((frame) => frame.type === "subscribe")).toMatchObject({ chatIds: ["c1"] });
    client.stop();
  });

  test("follows every chat a screen watches until each lets go", async () => {
    const { desktop, client } = await connected();
    const first = client.watch("c1");
    client.watch("c2");
    const again = client.watch("c1");
    first();
    // Requests arrive in order, so once this answers the subscribes before it have too.
    await client.request("list_chats", {});
    expect(desktop.received.filter((frame) => frame.type === "subscribe").at(-1)).toMatchObject({ chatIds: ["c1", "c2"] });
    again();
    await client.request("list_chats", {});
    expect(desktop.received.filter((frame) => frame.type === "subscribe").at(-1)).toMatchObject({ chatIds: ["c2"] });
    client.stop();
  });

  test("only Connect keeps a dispatched draft when the reply times out", async () => {
    const { client, clock } = await connected();
    const send = sendChatDraft(client, via, "c1", "sent", false);
    clock.run(60_000);
    await expect(send).rejects.toMatchObject({ code: via === "connect" ? "held" : "timeout" });
    expect(chatDraft(via, "c1")).toBe(via === "connect" ? "" : "sent");
    setChatDraft(via, "c1", "");
    client.stop();
  });

  test("expires an offline send without replaying it on reconnect", async () => {
    const { desktop, client, clock } = await connected();
    desktop.drop();
    await stateReached(client, "offline");
    setChatDraft(via, "c1", " expired ");
    const send = sendChatDraft(client, via, "c1", chatDraft(via, "c1"), false);
    expect(chatDraft(via, "c1")).toBe("");
    clock.run(60_000);
    await expect(send).rejects.toMatchObject({ code: "timeout" });
    expect(chatDraft(via, "c1")).toBe(" expired ");
    setChatDraft(via, "c1", "");
    const ready = nextEvent(client, "connected");
    clock.run(RETRY_MS);
    await ready;
    await client.request("list_chats", {});
    expect(desktop.received.filter((frame) => frame.type === "send")).toHaveLength(0);
    client.stop();
  });

  test("preserves newer edits when an offline steer expires", async () => {
    const { desktop, client, clock } = await connected();
    desktop.drop();
    await stateReached(client, "offline");
    const send = sendChatDraft(client, via, "c1", "first", true);
    setChatDraft(via, "c1", "newer");
    clock.run(60_000);
    await expect(send).rejects.toMatchObject({ code: "timeout" });
    expect(chatDraft(via, "c1")).toBe("newer");
    setChatDraft(via, "c1", "");
    client.stop();
  });

  test("dispatches an offline send once when reconnect wins the race", async () => {
    const { desktop, client, clock } = await connected();
    desktop.drop();
    await stateReached(client, "offline");
    const send = client.request("send", { chatId: "c1", text: "queued" });
    clock.run(RETRY_MS);
    await send;
    clock.run(60_000);
    desktop.drop();
    await stateReached(client, "offline");
    const ready = nextEvent(client, "connected");
    clock.run(RETRY_MS);
    await ready;
    await client.request("list_chats", {});
    expect(desktop.received.filter((frame) => frame.type === "send")).toEqual([
      expect.objectContaining({ text: "queued" }),
    ]);
    client.stop();
  });

  test("reconnects after the link drops, subscribes again, and fails what was in flight", async () => {
    const { desktop, client, clock } = await connected();
    client.watch("c1");
    await stateReached(client, "connected");
    const offline = stateReached(client, "offline");
    const inFlight = client.request("list_chats", {});
    desktop.drop();
    expect(await offline).toMatchObject({ status: "offline" });
    await expect(inFlight).rejects.toMatchObject({ code: "disconnected" });
    const reconnected = nextEvent(client, "connected");
    clock.run(RETRY_MS);
    expect(await reconnected).toEqual({ type: "connected", via, reconnect: true });
    const subscribes = desktop.received.filter((frame) => frame.type === "subscribe");
    expect(subscribes.at(-1)).toMatchObject({ chatIds: ["c1"] });
    // A second hello opened the new link.
    expect(desktop.received.filter((frame) => frame.type === "hello")).toHaveLength(2);
    client.stop();
  });

  test("waits for the connection with requests made while offline", async () => {
    const { desktop, client, clock } = await connected();
    const offline = stateReached(client, "offline");
    desktop.drop();
    await offline;
    const listed = client.request("list_chats", {});
    clock.run(RETRY_MS);
    expect((await listed).chats).toHaveLength(2);
    client.stop();
  });
});

describe("choosing a transport", () => {
  test("prefers a direct address, then Connect, then nothing", async () => {
    const desktop = new FakeDesktop();
    const saved = await pairDesktop(desktop.pairingLink({ connect: true }), deps(desktop));
    const reach = { fetch: desktop.fetch, openSocket: desktop.openSocket, probeMs: 20 };
    expect((await chooseTransport(saved, reach))?.kind).toBe("direct");
    desktop.reachable = false;
    expect((await chooseTransport(saved, reach))?.kind).toBe("connect");
    expect(await chooseTransport({ ...saved, connect: undefined }, reach)).toBeNull();
  });

  test("stops retrying when the desktop removed this phone", async () => {
    const desktop = new FakeDesktop();
    const saved = await pairDesktop(desktop.pairingLink(), deps(desktop));
    const { client } = clientFor(desktop, saved);
    const ready = nextEvent(client, "connected");
    client.start();
    await ready;
    const refused = stateReached(client, "refused");
    desktop.drop(4401);
    expect(await refused).toMatchObject({ message: "This phone was removed on the computer. Pair it again." });
    await expect(client.request("list_chats", {})).rejects.toBeInstanceOf(DesktopRequestError);
    client.stop();
  });

  test("stops retrying when the desktop no longer knows this phone's key", async () => {
    const desktop = new FakeDesktop();
    const saved = await pairDesktop(desktop.pairingLink(), deps(desktop));
    desktop.devices.length = 0;
    const { client } = clientFor(desktop, saved);
    const refused = stateReached(client, "refused");
    client.start();
    expect(await refused).toMatchObject({ message: "This phone was removed on the computer. Pair it again." });
    client.stop();
  });

  test("shows Connect's refusal when it's off for the desktop", async () => {
    const desktop = new FakeDesktop();
    const saved = await pairDesktop(desktop.pairingLink({ connect: true }), deps(desktop));
    desktop.reachable = false;
    desktop.relayClose = { code: 4402, reason: "connect_off" };
    const { client } = clientFor(desktop, saved);
    const refused = stateReached(client, "refused");
    client.start();
    expect(await refused).toMatchObject({ message: expect.stringContaining("Phaseo Connect is off") });
    client.stop();
  });

  test("says why Connect refused: removed, or payment due, and stops trying", async () => {
    for (const [close, message] of [
      [{ code: 4001, reason: "unauthorized" }, "This phone was removed on the computer. Pair it again."],
      [{ code: 4402, reason: "payment_required" }, expect.stringMatching(/^Payment due\./)],
    ] as const) {
      const desktop = new FakeDesktop();
      const saved = await pairDesktop(desktop.pairingLink({ connect: true }), deps(desktop));
      desktop.reachable = false;
      desktop.relayClose = close;
      const { client } = clientFor(desktop, saved);
      const refused = stateReached(client, "refused");
      client.start();
      expect(await refused).toMatchObject({ message });
      client.stop();
    }
  });

  test("keeps trying, and says why, while Connect can't check the workspace", async () => {
    const desktop = new FakeDesktop();
    const saved = await pairDesktop(desktop.pairingLink({ connect: true }), deps(desktop));
    desktop.reachable = false;
    desktop.relayClose = { code: 4503, reason: "entitlement_unavailable" };
    const { client } = clientFor(desktop, saved);
    const offline = stateReached(client, "offline");
    client.start();
    expect(await offline).toMatchObject({ message: expect.stringContaining("can't check this computer's workspace right now") });
    // Once the relay can check again, the next try gets in.
    desktop.relayClose = null;
    const connected = stateReached(client, "connected");
    client.retryNow();
    expect(await connected).toMatchObject({ via: "connect" });
    client.stop();
  });
});

describe("chat state", () => {
  const chat = (id: string, needsYou: boolean, updatedAt: string): PhoneChat => ({ id, title: id, mode: "chat", status: "idle", updatedAt, unread: false, needsYou });

  test("puts chats that need you first, then the newest", () => {
    const chats = sortChats([chat("a", false, "2026-11-01T10:00:00Z"), chat("b", true, "2026-11-01T08:00:00Z"), chat("c", false, "2026-11-01T11:00:00Z")]);
    expect(chats.map((entry) => entry.id)).toEqual(["b", "c", "a"]);
    expect(mergeChat(chats, chat("a", true, "2026-11-01T12:00:00Z")).map((entry) => entry.id)).toEqual(["a", "b", "c"]);
  });

  test("keeps approvals when a list row updates the open chat", () => {
    const detail = { ...chat("a", true, "2026-11-01T10:00:00Z"), approvals: [{ id: "x", title: "Run", description: "" }], questions: [] };
    expect(mergeDetail(detail, { ...chat("a", false, "2026-11-01T10:01:00Z"), status: "running" })).toMatchObject({ status: "running", approvals: [{ id: "x" }] });
    expect(mergeDetail(detail, { ...detail, approvals: [] }).approvals).toEqual([]);
  });

  test("keeps a triage chat's issue draft when a list row updates it, and takes the computer's next one", () => {
    const issueDraft = { repository: "phaseoteam/Phaseo", title: "Pairing hangs", body: "Steps", status: "draft" as const };
    const detail = { ...chat("a", false, "2026-11-01T10:00:00Z"), approvals: [], questions: [], issueDraft };
    expect(mergeDetail(detail, { ...chat("a", false, "2026-11-01T10:01:00Z"), status: "running" }).issueDraft).toEqual(issueDraft);
    expect(mergeDetail(detail, { ...detail, issueDraft: { ...issueDraft, status: "filed", number: 17 } }).issueDraft).toMatchObject({ status: "filed", number: 17 });
  });

  test("folds runs of activities and pages back from the first message", () => {
    const entries: PhoneEntry[] = [
      { kind: "activity", id: "t0", type: "reasoning", title: "Thinking", text: "" },
      { kind: "message", id: "m1", role: "user", text: "Hi", createdAt: "" },
      { kind: "activity", id: "t1", type: "tool", title: "ls", text: "" },
      { kind: "activity", id: "t2", type: "tool", title: "cat", text: "" },
      { kind: "message", id: "m2", role: "assistant", text: "Done", createdAt: "" },
    ];
    expect(chatItems(entries).map((item) => (item.kind === "message" ? item.message.id : item.kind === "activities" ? item.activities.map((entry) => entry.id).join("+") : item.id))).toEqual(["t0", "m1", "t1+t2", "m2"]);
    expect(firstMessageId(entries)).toBe("m1");
  });
});
