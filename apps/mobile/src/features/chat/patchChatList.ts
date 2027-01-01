import type { Chat } from "./types";

const ordered = (a: Chat, b: Chat) => Number(b.pinned) - Number(a.pinned) || b.updatedAt - a.updatedAt;

export function patchChatList(chats: readonly Chat[], id: string, chat: Chat | null): Chat[] {
  // IDs are unique. Most updates are to a recent chat, so stop looking once we find it.
  let previous = 0;
  while (previous < chats.length && chats[previous]!.id !== id) previous++;
  const next = chats.slice();
  // A new timestamp often leaves the active chat in place. Ties go before existing rows.
  if (chat && previous < chats.length &&
      (previous === 0 || ordered(chat, chats[previous - 1]!) > 0) &&
      (previous === chats.length - 1 || ordered(chat, chats[previous + 1]!) <= 0)) {
    next[previous] = chat;
    return next;
  }
  if (previous < chats.length) next.splice(previous, 1);
  if (chat) {
    const at = next.findIndex((entry) => ordered(chat, entry) <= 0);
    next.splice(at === -1 ? next.length : at, 0, chat);
  }
  return next;
}
