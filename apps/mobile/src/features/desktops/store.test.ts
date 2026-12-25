import { secureStorage } from "@/lib/storage";
import type { SavedDesktop } from "./reach";
import { desktopsStore, forgetDesktop, loadDesktops, renameDesktop, saveDesktop } from "./store";

jest.mock("@/lib/storage", () => ({
  secureStorage: { getItem: jest.fn(), setItem: jest.fn() },
}));

const a: SavedDesktop = {
  desktopId: "a", desktopName: "A", deviceId: "phone", deviceName: "Phone",
  relayToken: "token", privateKey: "private", publicKey: "public", desktopPublicKey: "desktop",
  direct: [], pairedAt: "2026-12-24",
};
const b = { ...a, desktopId: "b", desktopName: "B" };
const renamed = { ...b, desktopName: "Office" };

beforeEach(() => {
  desktopsStore.set(null);
  let stored = JSON.stringify([a, b]);
  jest.mocked(secureStorage.getItem).mockImplementation(async () => stored);
  jest.mocked(secureStorage.setItem).mockImplementation(async (_, value) => { stored = value; });
});

async function expectSaved(expected: SavedDesktop[]) {
  expect(desktopsStore.get()).toEqual(expected);
  desktopsStore.set(null);
  expect(await loadDesktops()).toEqual(expected);
}

test.each(["forget", "rename"])("preserves both changes with %s first", async (first) => {
  const forget = () => forgetDesktop("a");
  const rename = () => renameDesktop("b", "Office");
  await Promise.all(first === "forget" ? [forget(), rename()] : [rename(), forget()]);
  await expectSaved([renamed]);
});

test("renames a replacement pairing queued on a loaded store", async () => {
  await loadDesktops();
  const replacement = { ...b, relayToken: "new" };
  await Promise.all([saveDesktop(replacement), renameDesktop("b", "Office")]);
  await expectSaved([a, { ...renamed, relayToken: "new" }]);
});

test.each(["getItem", "setItem"] as const)("recovers after a failed %s", async (method) => {
  jest.mocked(secureStorage[method]).mockRejectedValueOnce(new Error("unavailable"));
  const failed = forgetDesktop("a");
  const next = renameDesktop("b", "Office");
  await expect(failed).rejects.toThrow("unavailable");
  await next;
  await expectSaved([a, renamed]);
});
