import { formatRelativeDay } from "@/lib/format";
import { chatGroup } from "./groups";
import type { Chat } from "./types";

function chatAt(date: Date): Chat {
  return {
    id: "chat", title: "Chat", models: [], modelSettings: {}, pinned: false, workspaceId: null,
    createdAt: date.getTime(), updatedAt: date.getTime(), preview: "",
  };
}

it.each([
  { month: 2, day: 8, label: "March 2026" },
  { month: 10, day: 1, label: "November 2026" },
])("uses local calendar days across the $label clock change in New York", ({ month, day, label }) => {
  const date = new Date(2026, month, day, 23, 55);
  const next = new Date(2026, month, day + 1, 0, 5);
  const chat = chatAt(date);
  expect(formatRelativeDay(date, next)).toBe("Yesterday");
  expect(formatRelativeDay(next, date)).toBe("Tomorrow");
  expect(chatGroup(chat, next)).toBe("Yesterday");
  expect(chatGroup(chat, new Date(2026, month, day + 6))).toBe("Previous 7 days");
  expect(chatGroup(chat, new Date(2026, month, day + 7))).toBe("Previous 30 days");
  expect(chatGroup(chat, new Date(2026, month, day + 30))).toBe(label);
});
