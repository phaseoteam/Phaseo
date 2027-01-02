import { useRouter } from "expo-router";
import { Orbit as OrbitIcon, Plus } from "lucide-react-native";
import { useEffect } from "react";
import { RefreshControl, ScrollView, View } from "react-native";
import { Badge, EmptyState, Header, IconButton, Row, Screen, Section, SkeletonRows, Text } from "@/components/ui";
import { ConnectionNotice, PairPrompt } from "@/features/desktops/CodeThreadList";
import { clientFor } from "@/features/desktops/connections";
import { chooseDesktop, workspaceDesktop, workspaceStore } from "@/features/desktops/picked";
import { useDesktops } from "@/features/desktops/store";
import { WorkspaceSwitcher } from "@/features/desktops/WorkspaceSwitcher";
import { useDesktopOrbits } from "./hooks";
import { OrbitPicture } from "./OrbitPicture";
import { needsYou, newOrbitHref, orbitHref, orbitStatusLine } from "./orbitModel";
import { OrbitsOffline } from "./OrbitSetup";

/**
 * The Orbits tab: the Orbits on the computer the app works with (or the first paired one). What they need from you
 * comes first, oldest first, then every Orbit with what it's doing. Orbits run on the computer; the phone talks to them.
 */
export function OrbitsHome() {
  const router = useRouter();
  const desktops = useDesktops();
  const workspace = workspaceStore.use();
  const desktop = workspaceDesktop(desktops, workspace) ?? desktops?.[0] ?? null;
  const desktopId = desktop?.desktopId;
  useEffect(() => { if (desktopId) chooseDesktop(desktopId); }, [desktopId]);
  const client = desktop ? clientFor(desktop) : null;
  const orbits = useDesktopOrbits(client);
  const open = (orbitId: string) => { if (desktop) router.push(orbitHref(desktop.desktopId, orbitId)); };
  const make = orbits.setup && desktop ? () => router.push(newOrbitHref(desktop.desktopId)) : undefined;

  return (
    <Screen>
      <Header sidebar large title="Orbits" subtitle={desktop ? `On ${desktop.desktopName}` : null} right={make ? <IconButton icon={Plus} label="New Orbit" onPress={make} /> : null} />
      {desktops == null ? <SkeletonRows count={4} /> : !desktop || !client ? <PairPrompt /> : (
        <ScrollView contentContainerClassName="pb-8" refreshControl={<RefreshControl refreshing={false} onRefresh={orbits.reload} />}>
          {desktops.length > 1 ? <View className="px-2"><WorkspaceSwitcher /></View> : null}
          <ConnectionNotice client={client} />
          <OrbitsOffline client={client} desktopName={desktop.desktopName} />
          {orbits.state === "loading" ? <SkeletonRows count={3} /> : null}
          {orbits.state === "unsupported" ? (
            <EmptyState icon={OrbitIcon} title="Update Phaseo on this computer" body={`Orbits reach your phone in a newer Phaseo for desktop. Update it on ${desktop.desktopName}, then come back.`} />
          ) : null}
          {orbits.state === "error" ? <EmptyState icon={OrbitIcon} title="Couldn't read its Orbits" body={orbits.message} action="Try again" onAction={orbits.reload} /> : null}
          {orbits.state === "ready" && !orbits.orbits.length ? (
            <EmptyState icon={OrbitIcon} title="No Orbits yet" body={`Orbits are agents that look after a job for you on ${desktop.desktopName}: an inbox, a topic, a codebase. ${make ? "Make one here, or" : "Make one"} in Phaseo for desktop, under Orbits.`} action={make ? "New Orbit" : undefined} onAction={make} />
          ) : null}
          {orbits.state === "ready" && orbits.orbits.length ? (
            <>
              <NeedsYou orbits={orbits.orbits} open={open} />
              <Section title="Your Orbits">
                {orbits.orbits.map((orbit, index) => (
                  <Row
                    key={orbit.id}
                    title={orbit.name}
                    subtitle={orbitStatusLine(orbit)}
                    leading={<OrbitPicture picture={orbit.picture} />}
                    trailing={orbit.primary ? <Badge label="Primary" /> : null}
                    onPress={() => open(orbit.id)}
                    last={index === orbits.orbits.length - 1}
                  />
                ))}
              </Section>
            </>
          ) : null}
        </ScrollView>
      )}
    </Screen>
  );
}

/** Open requests across Orbits, each opening its Orbit, where it's answered. */
function NeedsYou({ orbits, open }: { orbits: Parameters<typeof needsYou>[0]; open(orbitId: string): void }) {
  const waiting = needsYou(orbits);
  if (!waiting.length) return null;
  return (
    <Section title="Needs you" description={waiting.length === 1 ? "1 request" : `${waiting.length} requests`}>
      {waiting.map(({ orbit, request }, index) => (
        <Row
          key={`${orbit.id}:${request.id}`}
          title={request.title}
          subtitle={request.options?.length ? `${orbit.name}: ${request.options.join(" or ")}` : orbit.name}
          leading={<OrbitPicture picture={orbit.picture} size={28} />}
          onPress={() => open(orbit.id)}
          numberOfLines={2}
          last={index === waiting.length - 1}
        />
      ))}
      <Text variant="caption" className="px-4 pt-2">Answer in the Orbit, or reply in its chat.</Text>
    </Section>
  );
}
