import { patchChatList } from "./patchChatList";
import type { Chat } from "./types";

const row = (id: string, updatedAt: number, pinned = false): Chat => ({
  id, title: id, updatedAt, pinned, createdAt: 0, preview: "", models: [], modelSettings: {}, workspaceId: null,
});

test("a finished answer moves before equal timestamps but below pins without changing the old list", () => {
  const pin = row("pin", 1, true);
  const first = row("first", 5);
  const old = row("old", 2);
  const chats = Object.freeze([pin, first, old]);
  const updated = row("old", 5);
  expect(patchChatList(chats, old.id, updated)).toEqual([pin, updated, first]);
  expect(patchChatList(chats, "new", row("new", 0))).toEqual([...chats, row("new", 0)]);
  expect(patchChatList(chats, first.id, null)).toEqual([pin, old]);
});

test("updating the newest chat skips ID comparisons for older rows", () => {
  const read = jest.fn(() => "older");
  const older = Object.defineProperty(row("older", 1), "id", { get: read });
  const updated = row("first", 3);
  const next = patchChatList([row("first", 2), older], updated.id, updated);
  expect(next[0]).toBe(updated);
  expect(next[1]).toBe(older);
  expect(read).not.toHaveBeenCalled();
});
