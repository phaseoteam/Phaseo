import { it, expect, beforeEach, afterEach, vi } from "vitest";
import type * as StorageModule from "./userStorage";

const originalWindow = Object.getOwnPropertyDescriptor(globalThis, "window");
const values = new Map<string, string>();
async function newDocument(): Promise<typeof StorageModule> {
	vi.resetModules();
	return vi.importActual<typeof StorageModule>("./userStorage");
}
beforeEach(() => {
	values.clear();
	Object.defineProperty(globalThis, "window", { configurable: true, value: { localStorage: {
		getItem: (key: string) => values.get(key) ?? null,
		setItem: (key: string, value: string) => values.set(key, value),
		removeItem: (key: string) => values.delete(key),
	} } });
});
afterEach(() => {
	if (originalWindow) Object.defineProperty(globalThis, "window", originalWindow);
	else Reflect.deleteProperty(globalThis, "window");
});

it("isolates Try drafts across same-tab account switches and consumes guest returns once", async () => {
	Object.defineProperty(window, "sessionStorage", { value: window.localStorage });
	const alice = await newDocument();
	alice.initializeChatStorage("alice");
	const first = await import("./modelTryDraft");
	first.saveModelTryDraft("model", "private");
	const bob = await newDocument();
	bob.initializeChatStorage("bob");
	const second = await import("./modelTryDraft");
	expect(second.takeModelTryDraft("model", null)).toBeNull();
	second.saveModelTryDraft("model", "billing");
	expect(second.takeModelTryDraft("model", null)).toBe("billing");
	second.saveModelTryDraft("model", "guest", "nonce");
	expect(second.takeModelTryDraft("model", "wrong")).toBeNull();
	second.saveModelTryDraft("model", "guest", "nonce");
	expect(second.takeModelTryDraft("model", "nonce")).toBe("guest");
	expect(second.takeModelTryDraft("model", "nonce")).toBeNull();
});

it("does not read or write before session initialization", async () => {
	const storage = await newDocument();
	values.set("notes", "legacy private notes");
	expect(storage.chatLocalStorage.getItem("notes")).toBeNull();
	storage.chatLocalStorage.setItem("notes", "early write");
	expect(values.get("notes")).toBe("legacy private notes");
	expect(() => storage.chatStorageKey("phaseo-chat")).toThrow();
});

it("isolates two users and restores only their own data on a later visit", async () => {
	const alice = await newDocument();
	alice.initializeChatStorage("alice");
	alice.chatLocalStorage.setItem("notes", "Alice's notes");
	const aliceDb = alice.chatStorageKey("phaseo-chat");
	alice.observeChatStorageIdentity(null, true);
	expect(alice.chatLocalStorage.getItem("notes")).toBeNull();
	expect(alice.initializeChatStorage("bob")).toBe(false);
	// A delayed callback cannot write into Bob's scope after sign-out.
	alice.chatLocalStorage.setItem("notes", "late callback");
	expect(() => alice.chatStorageKey("phaseo-chat")).toThrow();
	const bob = await newDocument();
	bob.initializeChatStorage("bob");
	expect(bob.chatLocalStorage.getItem("notes")).toBeNull();
	expect(bob.chatStorageKey("phaseo-chat")).not.toBe(aliceDb);
	bob.chatLocalStorage.setItem("notes", "Bob's notes");
	const aliceAgain = await newDocument();
	aliceAgain.initializeChatStorage("alice");
	expect(aliceAgain.chatLocalStorage.getItem("notes")).toBe("Alice's notes");
	expect(aliceAgain.chatStorageKey("phaseo-chat")).toBe(aliceDb);
});

it("locks on direct account switches but not same-user token refreshes", async () => {
	const storage = await newDocument();
	storage.initializeChatStorage("alice");
	storage.observeChatStorageIdentity("alice");
	expect(storage.initializeChatStorage("alice")).toBe(true);
	storage.observeChatStorageIdentity("bob");
	expect(() => storage.chatStorageKey("phaseo-chat")).toThrow();
	expect(storage.initializeChatStorage("bob")).toBe(false);
});

it("never assigns unowned legacy data or guest history to a signed-in user", async () => {
	values.set("notes", "unowned history");
	const guest = await newDocument();
	guest.initializeChatStorage(null);
	guest.chatLocalStorage.setItem("notes", "guest notes");
	const guestDb = guest.chatStorageKey("phaseo-chat");
	const secondGuest = await newDocument();
	secondGuest.initializeChatStorage(null);
	expect(secondGuest.chatStorageKey("phaseo-chat")).not.toBe(guestDb);
	const alice = await newDocument();
	alice.initializeChatStorage("alice");
	expect(alice.chatLocalStorage.getItem("notes")).toBeNull();
	expect(values.get("notes")).toBe("unowned history");
});

it("limits fake response settings to the selected model and signed-in account", async () => {
	const alice = await newDocument();
	alice.initializeChatStorage("alice");
	const first = await import("./providerLock");
	const settings = { outcome: "limit", latencyMs: 200, tokensPerSecond: 12 };
	first.saveSimulation("lab/atlas", settings);
	expect(first.providerLock("fake-provider", "lab/atlas").simulation).toEqual(settings);
	expect(first.providerLock("real", "lab/atlas")).toEqual({ provider: { only: ["real"] } });
	expect(first.providerLock("fake-provider", "lab/prism").simulation).toEqual(first.defaultSimulation);
	const bob = await newDocument();
	bob.initializeChatStorage("bob");
	const second = await import("./providerLock");
	expect(second.simulationSettings("lab/atlas")).toEqual(second.defaultSimulation);
});
