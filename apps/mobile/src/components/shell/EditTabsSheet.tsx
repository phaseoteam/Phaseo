import { ArrowDown, ArrowUp } from "lucide-react-native";
import { View } from "react-native";
import { Button, Icon, IconButton, Sheet, Switch, Text } from "@/components/ui";
import { ALL_TABS, DEFAULT_TABS, MAX_TABS, MIN_TABS, moveTab, tabsStore, toggleTab } from "./tabs";

/**
 * Edit tabs: which of Chat, Code, Orbits, Models, Providers and Usage the bar shows (two to five), and their order.
 * Shown tabs come first, in order, with arrows to move them; the rest follow, off. Saved on this phone at once.
 */
export function EditTabsSheet({ open, onClose }: { open: boolean; onClose(): void }) {
  const shown = tabsStore.use();
  const rows = [...shown.map((id) => ALL_TABS.find((tab) => tab.id === id)!), ...ALL_TABS.filter((tab) => !shown.includes(tab.id))];
  return (
    <Sheet open={open} onClose={onClose}>
      <View className="gap-1 px-4 pb-2 pt-4">
        <Text variant="title">Edit tabs</Text>
        <Text variant="muted">Pick {MIN_TABS} to {MAX_TABS} tabs for the bar and put them in order. Everything else stays in the sidebar.</Text>
      </View>
      {rows.map((tab, index) => {
        const on = shown.includes(tab.id), position = shown.indexOf(tab.id);
        const full = !on && shown.length >= MAX_TABS, last = on && shown.length <= MIN_TABS;
        return (
          <View key={tab.id} className={`flex-row items-center gap-3 py-2 pl-4 pr-2 ${index < rows.length - 1 ? "border-b border-border" : ""}`}>
            <Icon icon={tab.icon} tone={on ? "foreground" : "muted"} size={20} />
            <View className="flex-1">
              <Text variant="body">{tab.label}</Text>
              <Text variant="caption">{full ? `Turn one off first: the bar holds ${MAX_TABS}` : tab.description}</Text>
            </View>
            {on ? (
              <>
                <IconButton icon={ArrowUp} label={`Move ${tab.label} up`} onPress={position > 0 ? () => tabsStore.set(moveTab(shown, tab.id, -1)) : undefined} tone={position > 0 ? "foreground" : "muted"} />
                <IconButton icon={ArrowDown} label={`Move ${tab.label} down`} onPress={position < shown.length - 1 ? () => tabsStore.set(moveTab(shown, tab.id, 1)) : undefined} tone={position < shown.length - 1 ? "foreground" : "muted"} />
              </>
            ) : null}
            <Switch value={on} disabled={full || last} accessibilityLabel={`Show ${tab.label} in the tab bar`} onValueChange={() => tabsStore.set(toggleTab(shown, tab.id))} />
          </View>
        );
      })}
      <View className="flex-row justify-between px-4 pb-4 pt-3">
        <Button label="Reset" variant="ghost" size="sm" onPress={() => tabsStore.set([...DEFAULT_TABS])} />
        <Button label="Done" size="sm" onPress={onClose} />
      </View>
    </Sheet>
  );
}
