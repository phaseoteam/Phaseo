import { useRouter } from "expo-router";
import { Monitor, SquarePen } from "lucide-react-native";
import { useEffect, useState } from "react";
import { View } from "react-native";
import { EmptyState, Header, IconButton, Screen, SearchField, SkeletonRows } from "@/components/ui";
import { useLayout } from "@/hooks/useLayout";
import { CodeThreadList, ConnectionNotice, PairPrompt } from "./CodeThreadList";
import { clientFor } from "./connections";
import { chooseDesktop, workspaceDesktop, workspaceStore } from "./picked";
import { newDesktopChatHref } from "./routes";
import { useDesktops } from "./store";
import { WorkspaceSwitcher } from "./WorkspaceSwitcher";

/**
 * `/code` with no thread open: the computer the app works with (or the first paired one, which it switches to). On a
 * phone, the Code tab's home lists that computer's projects and threads with search and New thread, as its sidebar
 * does; split layouts keep them in the sidebar and show a prompt here. Without a computer, how to pair one.
 */
export function CodeHome() {
  const router = useRouter();
  const { split } = useLayout();
  const desktops = useDesktops();
  const workspace = workspaceStore.use();
  const desktop = workspaceDesktop(desktops, workspace) ?? desktops?.[0] ?? null;
  const desktopId = desktop?.desktopId;
  const [query, setQuery] = useState("");
  useEffect(() => { if (desktopId) chooseDesktop(desktopId); }, [desktopId]);
  const newThread = desktop ? <IconButton icon={SquarePen} label={`New thread on ${desktop.desktopName}`} onPress={() => router.push(newDesktopChatHref(desktop.desktopId))} /> : null;
  return (
    <Screen>
      <Header sidebar large={!split} title={split ? desktop?.desktopName ?? "Your computers" : "Code"} subtitle={!split && desktop ? `On ${desktop.desktopName}` : null} right={!split ? newThread : null} />
      {desktops == null ? <SkeletonRows count={4} /> : !desktop ? <PairPrompt /> : split ? (
        <>
          <ConnectionNotice client={clientFor(desktop)} />
          <EmptyState
            className="flex-1"
            icon={Monitor}
            title="Pick a thread"
            body="Its projects and threads are in the sidebar."
            action="New thread"
            onAction={() => router.replace(newDesktopChatHref(desktop.desktopId))}
          />
        </>
      ) : (
        <View className="flex-1">
          {desktops.length > 1 ? <View className="px-2"><WorkspaceSwitcher /></View> : null}
          <View className="px-4 pb-2"><SearchField value={query} onChangeText={setQuery} placeholder="Search threads" /></View>
          <CodeThreadList desktop={desktop} query={query} selectedChatId={null} open={(href) => router.push(href)} />
        </View>
      )}
    </Screen>
  );
}
