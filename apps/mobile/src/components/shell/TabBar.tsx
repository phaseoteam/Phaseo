import { usePathname } from "expo-router";
import { useEffect, useState } from "react";
import { Keyboard, Pressable, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { Icon, Text } from "@/components/ui";
import { haptic } from "@/lib/haptics";
import { cn } from "@/lib/cn";
import { useAuth } from "@/providers/AuthProvider";
import { showsTabBar, tabOf, TABS } from "./navigation";
import { useOpenScreen } from "./useOpenScreen";

/**
 * The phone's tab bar under each tab's home screen: Chat, Code, Orbits and Models. A tab opens the way the sidebar does
 * (useOpenScreen), so back still unwinds to the launch screen. It steps aside while the keyboard is up, so the composer
 * keeps its place above the keyboard.
 */
export function TabBar() {
  const pathname = usePathname();
  const signedIn = Boolean(useAuth().session);
  const open = useOpenScreen();
  const insets = useSafeAreaInsets();
  const keyboard = useKeyboardShown();
  if (keyboard || !showsTabBar(pathname, signedIn)) return null;
  const current = tabOf(pathname);
  return (
    <View accessibilityRole="tablist" className="flex-row border-t border-border bg-background px-2 pt-1.5" style={{ paddingBottom: Math.max(insets.bottom, 8) }}>
      {TABS.map((tab) => {
        const selected = current === tab.href;
        return (
          <Pressable
            key={tab.href}
            accessibilityRole="tab"
            accessibilityState={{ selected }}
            accessibilityLabel={tab.label}
            onPress={() => { if (selected) return; haptic("selection"); open(tab.href); }}
            className="flex-1 items-center gap-0.5 rounded-md py-1 active:bg-accent"
          >
            <Icon icon={tab.icon} tone={selected ? "foreground" : "muted"} size={22} />
            <Text variant="caption" className={cn(selected && "font-semibold text-foreground")}>{tab.label}</Text>
          </Pressable>
        );
      })}
    </View>
  );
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
