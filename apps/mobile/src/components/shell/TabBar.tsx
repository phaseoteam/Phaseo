import { usePathname, useRouter, type Href } from "expo-router";
import { Columns3, MessageSquare, Pencil, SquarePen } from "lucide-react-native";
import { useEffect, useRef, useState } from "react";
import { ActivityIndicator, Keyboard, Modal, Pressable, StyleSheet, useWindowDimensions, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { Icon, measureAnchor, Text, type Anchor, type MenuAction, type ViewRef } from "@/components/ui";
import { listChats } from "@/features/chat/db";
import { clientFor } from "@/features/desktops/connections";
import { workspaceDesktop, workspaceStore } from "@/features/desktops/picked";
import { desktopChatHref, newDesktopChatHref } from "@/features/desktops/routes";
import { useDesktops } from "@/features/desktops/store";
import { OrbitPicture } from "@/features/orbits/OrbitPicture";
import { codeThreads, orbitHref, orbitStatusLine, ORBITS_HREF } from "@/features/orbits/orbitModel";
import { haptic } from "@/lib/haptics";
import { cn } from "@/lib/cn";
import { useAuth } from "@/providers/AuthProvider";
import { EditTabsSheet } from "./EditTabsSheet";
import { sectionOf, showsTabBar, tabOf } from "./navigation";
import { tabsOf, tabsStore, type TabItem } from "./tabs";
import { useOpenScreen } from "./useOpenScreen";

/** At least this much room under the bar, for Android's gesture handle when the system reports no inset. */
const MIN_BOTTOM = 20;
const RECENTS = 5;

/**
 * The phone's tab bar: it floats above each tab's home screen, inset from the edges and the gesture handle. A tab opens
 * the way the sidebar does (useOpenScreen), so back still unwinds to the launch screen. Long-pressing a tab opens a
 * small list just above it, as Claude's app does: what that tab had recently (chats, the computer's threads, Orbits),
 * then its New action and Edit tabs, where the person chooses and orders the tabs. It steps aside while the keyboard
 * is up, so the composer keeps its place.
 */
export function TabBar() {
  const pathname = usePathname();
  const signedIn = Boolean(useAuth().session);
  const open = useOpenScreen();
  const insets = useSafeAreaInsets();
  const keyboard = useKeyboardShown();
  const tabs = tabsOf(tabsStore.use());
  const recents = useRecents();
  const [editing, setEditing] = useState(false);
  const [popover, setPopover] = useState<Popover | null>(null);
  const homes = tabs.map((tab) => tab.href);
  // The list opens at once; items from the computer fill it when they arrive, unless it was closed or another opened.
  const showRecents = (tab: TabItem, anchor: Anchor | null) => {
    const opened: Popover = { tab, anchor, actions: null };
    setPopover(opened);
    void recents(tab, pathname).then((actions) => setPopover((current) => (current?.tab.id === tab.id && current.anchor === anchor ? { ...current, actions } : current)));
    return opened;
  };
  if (keyboard || !showsTabBar(pathname, signedIn, homes)) return <EditTabsSheet open={editing} onClose={() => setEditing(false)} />;
  const close = () => setPopover(null);
  const current = tabOf(pathname, homes);
  return (
    <View className="bg-background px-3 pt-1" style={{ paddingBottom: Math.max(insets.bottom, MIN_BOTTOM) + 4 }}>
      <View
        accessibilityRole="tablist"
        className="flex-row gap-1 rounded-md border border-border bg-card p-1"
        style={{ elevation: 6, shadowColor: "#000", shadowOpacity: 0.18, shadowRadius: 12, shadowOffset: { width: 0, height: 4 } }}
      >
        {tabs.map((tab) => (
          <TabButton
            key={tab.id}
            tab={tab}
            selected={current === tab.href}
            onPress={() => { haptic("selection"); open(tab.href); }}
            onLongPress={(anchor) => { showRecents(tab, anchor); }}
          />
        ))}
      </View>
      {popover ? <TabPopover popover={popover} onClose={close} onEdit={() => { close(); setEditing(true); }} /> : null}
      <EditTabsSheet open={editing} onClose={() => setEditing(false)} />
    </View>
  );
}

type Popover = { tab: TabItem; anchor: Anchor | null; actions: MenuAction[] | null };
const POPOVER_WIDTH = 288;
const popoverTitle: Partial<Record<TabItem["id"], string>> = { chat: "Recent chats", code: "Recent threads", orbits: "Your Orbits" };

/**
 * A tab's long-press list, as Claude's app has it: a small panel just above the tab (centred on it, kept on screen),
 * recent items first, then the tab's New action and Edit tabs. A tap anywhere else, or back, closes it.
 */
function TabPopover({ popover, onClose, onEdit }: { popover: Popover; onClose(): void; onEdit(): void }) {
  const { width, height } = useWindowDimensions();
  const panel = Math.min(POPOVER_WIDTH, width - 24);
  const anchor = popover.anchor;
  const centre = anchor ? anchor.x + anchor.width / 2 : width / 2;
  const left = Math.min(Math.max(centre - panel / 2, 12), width - panel - 12);
  const bottom = anchor ? Math.max(height - anchor.y + 10, 80) : 120;
  const items = popover.actions?.filter((action) => action.key !== "new") ?? [];
  const create = popover.actions?.find((action) => action.key === "new");
  const run = (action: MenuAction) => { onClose(); action.onPress(); };
  const title = popoverTitle[popover.tab.id];
  return (
    <Modal visible transparent animationType="fade" statusBarTranslucent navigationBarTranslucent onRequestClose={onClose}>
      <Pressable accessibilityRole="button" accessibilityLabel="Close" style={StyleSheet.absoluteFill} onPress={onClose} />
      <View
        accessibilityRole="menu"
        accessibilityLabel={`${popover.tab.label}: recent items`}
        className="rounded-md border border-border bg-card py-1"
        style={{ position: "absolute", left, bottom, width: panel, elevation: 10, shadowColor: "#000", shadowOpacity: 0.25, shadowRadius: 16, shadowOffset: { width: 0, height: 6 } }}
      >
        {title ? <Text variant="caption" className="px-3 pb-1 pt-1.5">{title}</Text> : null}
        {!popover.actions ? <View className="h-11 items-center justify-center"><ActivityIndicator size="small" /></View> : null}
        {items.map((action) => <PopoverRow key={action.key} action={action} onPress={() => run(action)} />)}
        {create || items.length ? <View className="mx-3 my-1 h-px bg-border" /> : null}
        {create ? <PopoverRow action={create} onPress={() => run(create)} /> : null}
        <PopoverRow action={{ key: "edit-tabs", label: "Edit tabs", icon: Pencil, onPress: onEdit }} onPress={onEdit} muted />
      </View>
    </Modal>
  );
}

function PopoverRow({ action, onPress, muted }: { action: MenuAction; onPress(): void; muted?: boolean }) {
  return (
    <Pressable
      accessibilityRole="menuitem"
      accessibilityState={{ disabled: action.disabled }}
      disabled={action.disabled}
      onPress={onPress}
      className="mx-1 flex-row items-center gap-2.5 rounded-md px-2 py-2 active:bg-accent"
    >
      {action.leading ?? (action.icon ? <Icon icon={action.icon} tone={muted || action.disabled ? "muted" : "foreground"} size={17} /> : null)}
      <View className="flex-1">
        <Text variant="body" numberOfLines={1} className={cn((muted || action.disabled) && "text-muted-foreground")}>{action.label}</Text>
        {action.description ? <Text variant="caption" numberOfLines={1}>{action.description}</Text> : null}
      </View>
    </Pressable>
  );
}

function TabButton({ tab, selected, onPress, onLongPress }: { tab: TabItem; selected: boolean; onPress(): void; onLongPress(anchor: Anchor | null): void }) {
  const ref = useRef<ViewRef>(null);
  return (
    <Pressable
      ref={ref}
      accessibilityRole="tab"
      accessibilityState={{ selected }}
      accessibilityLabel={tab.label}
      accessibilityHint="Long press for recent items and Edit tabs"
      accessibilityActions={[{ name: "longpress", label: `${tab.label}: recent items and Edit tabs` }]}
      onAccessibilityAction={() => void measureAnchor(ref).then(onLongPress)}
      onPress={() => { if (!selected) onPress(); }}
      onLongPress={() => { haptic("longPress"); void measureAnchor(ref).then(onLongPress); }}
      delayLongPress={350}
      className={cn("flex-1 items-center gap-0.5 rounded-md py-1.5 active:bg-accent", selected && "bg-accent")}
    >
      <Icon icon={tab.icon} tone={selected ? "foreground" : "muted"} size={21} />
      <Text variant="caption" numberOfLines={1} className={cn(selected && "font-semibold text-foreground")}>{tab.label}</Text>
    </Pressable>
  );
}

/**
 * What a tab's long-press lists above its New action. Chats come from this phone; threads and Orbits from the computer
 * the app works with, asked for at once (a computer that doesn't answer in a few seconds is said so).
 */
function useRecents() {
  const router = useRouter();
  const openScreen = useOpenScreen();
  const desktops = useDesktops();
  const workspace = workspaceStore.use();
  const desktop = workspaceDesktop(desktops, workspace) ?? desktops?.[0] ?? null;
  return async (tab: TabItem, pathname: string): Promise<MenuAction[]> => {
    // A chat opened from Chat takes the open one's place, as the sidebar's list does; from elsewhere it opens over it.
    const go = (href: string) => (sectionOf(pathname) === sectionOf(href) && tab.id === "chat" ? router.replace(href as Href) : openScreen(href));
    if (tab.id === "chat") {
      const chats = listChats().slice(0, RECENTS);
      return [
        ...chats.map((chat) => ({ key: chat.id, label: chat.title || "New chat", icon: MessageSquare, onPress: () => go(`/chat/${chat.id}`) })),
        { key: "new", label: "New chat", icon: SquarePen, onPress: () => go("/chat/new") },
      ];
    }
    if (tab.id === "models") return [{ key: "compare", label: "Compare models", icon: Columns3, onPress: () => openScreen("/compare") }];
    if ((tab.id !== "code" && tab.id !== "orbits") || !desktop) return [];
    const client = clientFor(desktop);
    const unreachable: MenuAction = { key: "offline", label: `Can't reach ${desktop.desktopName}`, disabled: true, onPress: () => {} };
    if (tab.id === "code") {
      const threads = await client.request("list_chats", { limit: RECENTS * 2 }, { timeoutMs: 4000 }).then((page) => codeThreads(page.chats).slice(0, RECENTS), () => null);
      return [
        ...(threads ?? []).map((chat) => ({ key: chat.id, label: chat.title, description: chat.project ?? undefined, icon: MessageSquare, onPress: () => openScreen(String(desktopChatHref(desktop.desktopId, chat.id))) })),
        ...(threads ? [] : [unreachable]),
        { key: "new", label: `New thread on ${desktop.desktopName}`, icon: SquarePen, onPress: () => openScreen(String(newDesktopChatHref(desktop.desktopId))) },
      ];
    }
    const orbits = await client.request("list_orbits", {}, { timeoutMs: 4000 }).then((result) => result.orbits, () => null);
    if (!orbits) return [unreachable];
    return orbits.slice(0, RECENTS).map((orbit) => ({
      key: orbit.id, label: orbit.name, description: orbitStatusLine(orbit), leading: <OrbitPicture picture={orbit.picture} size={24} />,
      onPress: () => (pathname === ORBITS_HREF ? router.push(orbitHref(desktop.desktopId, orbit.id)) : openScreen(String(orbitHref(desktop.desktopId, orbit.id)))),
    }));
  };
}

function useKeyboardShown() {
  const [shown, setShown] = useState(false);
  useEffect(() => {
    const show = Keyboard.addListener("keyboardDidShow", () => setShown(true));
    const hide = Keyboard.addListener("keyboardDidHide", () => setShown(false));
    return () => { show.remove(); hide.remove(); };
  }, []);
  return shown;
}
