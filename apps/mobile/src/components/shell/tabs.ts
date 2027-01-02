import { Bot, ChartNoAxesColumn, MessageCircle, Orbit, Server, SquareTerminal, type LucideIcon } from "lucide-react-native";
import { kv } from "@/lib/storage";
import { createStore } from "@/lib/store";

export type TabId = "chat" | "code" | "orbits" | "models" | "providers" | "usage";
export type TabItem = { id: TabId; href: string; label: string; icon: LucideIcon; description: string };

/** Every tab the bar can show; the person picks which and in what order (Edit tabs). */
export const ALL_TABS: readonly TabItem[] = [
  { id: "chat", href: "/chat", label: "Chat", icon: MessageCircle, description: "Chat with any model" },
  { id: "code", href: "/code", label: "Code", icon: SquareTerminal, description: "Threads on your computer" },
  { id: "orbits", href: "/orbits", label: "Orbits", icon: Orbit, description: "Agents that look after a job" },
  { id: "models", href: "/models", label: "Models", icon: Bot, description: "The model catalogue" },
  { id: "providers", href: "/providers", label: "Providers", icon: Server, description: "Who serves each model" },
  { id: "usage", href: "/account/usage", label: "Usage", icon: ChartNoAxesColumn, description: "What your workspace spent" },
];
export const DEFAULT_TABS: readonly TabId[] = ["chat", "code", "orbits", "models"];
export const MIN_TABS = 2;
export const MAX_TABS = 5;

/** A stored choice made safe: known tabs, each once, between MIN_TABS and MAX_TABS, else the default. */
export function cleanTabs(value: unknown): TabId[] {
  if (!Array.isArray(value)) return [...DEFAULT_TABS];
  const known = new Set(ALL_TABS.map((tab) => tab.id));
  const tabs = [...new Set(value.filter((id): id is TabId => typeof id === "string" && known.has(id as TabId)))].slice(0, MAX_TABS);
  return tabs.length >= MIN_TABS ? tabs : [...DEFAULT_TABS];
}
export const tabsOf = (ids: readonly TabId[]) => ids.map((id) => ALL_TABS.find((tab) => tab.id === id)!).filter(Boolean);

/** Moves a tab one place up (-1) or down (1). */
export function moveTab(ids: readonly TabId[], id: TabId, by: -1 | 1): TabId[] {
  const from = ids.indexOf(id), to = from + by;
  if (from < 0 || to < 0 || to >= ids.length) return [...ids];
  const next = [...ids];
  [next[from], next[to]] = [next[to]!, next[from]!];
  return next;
}
/** Shows or hides a tab, keeping between MIN_TABS and MAX_TABS; a shown tab goes at the end. */
export function toggleTab(ids: readonly TabId[], id: TabId): TabId[] {
  if (ids.includes(id)) return ids.length > MIN_TABS ? ids.filter((value) => value !== id) : [...ids];
  return ids.length < MAX_TABS ? [...ids, id] : [...ids];
}

const KEY = "phaseo.tabs";
/** The tabs this phone shows, saved on the phone. */
export const tabsStore = createStore<TabId[]>([...DEFAULT_TABS]);
let changed = false;
void kv.getItem(KEY).then((text) => {
  if (changed || !text) return;
  try { tabsStore.set(cleanTabs(JSON.parse(text))); } catch { /* the default stays */ }
});
tabsStore.subscribe(() => { changed = true; void kv.setItem(KEY, JSON.stringify(tabsStore.get())); });
