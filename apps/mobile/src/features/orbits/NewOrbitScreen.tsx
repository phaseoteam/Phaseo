import { useRouter } from "expo-router";
import { useMemo, useState } from "react";
import { Pressable, ScrollView, View } from "react-native";
import { KeyboardAvoidingView } from "react-native-keyboard-controller";
import { Button, EmptyState, Header, OptionSheet, Row, Screen, Section, Text, TextField, toastError } from "@/components/ui";
import { ConnectionNotice } from "@/features/desktops/CodeThreadList";
import { clientFor, useConnection } from "@/features/desktops/connections";
import { DesktopModelSheet } from "@/features/desktops/DesktopModelSheet";
import { useDesktopModels, useDesktopProjects } from "@/features/desktops/hooks";
import { choiceIn, choiceLabel, newThreadModel, type ModelChoice } from "@/features/desktops/newThread";
import { orbitPictureColors, phoneLimits, type PhoneOrbitPictureInput } from "@/features/desktops/protocol";
import { useDesktop } from "@/features/desktops/store";
import { cn } from "@/lib/cn";
import { haptic } from "@/lib/haptics";
import { createOrbit } from "./hooks";
import { OrbitPicture } from "./OrbitPicture";
import { ORBIT_COLORS, ORBIT_EMOJI, ORBIT_SETUP_PROTOCOL, orbitHref, shownPicture } from "./orbitModel";

const NO_PROJECT = "none";

/**
 * A new Orbit on a computer, from the phone: its name, picture, job (or none, to tell it in its chat), project and model,
 * picked as a new Code thread's is. It runs on the computer like one made in its window.
 */
export function NewOrbitScreen({ desktopId }: { desktopId: string }) {
  const router = useRouter();
  const desktop = useDesktop(desktopId);
  const client = desktop ? clientFor(desktop) : null;
  const connection = useConnection(client);
  const projects = useDesktopProjects(client);
  const [name, setName] = useState("");
  const [job, setJob] = useState("");
  const [picture, setPicture] = useState<PhoneOrbitPictureInput>({ kind: "emoji", emoji: ORBIT_EMOJI[0], color: "blue" });
  const [project, setProject] = useState<string | null>(null);
  const [sheet, setSheet] = useState<"project" | "model" | null>(null);
  const { list } = useDesktopModels(client, project, "code");
  const [picked, setPicked] = useState<ModelChoice | null>(null);
  const choice = list ? choiceIn(list, picked) : null;
  const [busy, setBusy] = useState(false);
  const options = useMemo(() => (projects ?? []).filter((entry) => !entry.archived && !entry.worktreeOf).map((entry) => ({ value: entry.id, label: entry.name })), [projects]);
  const projectName = project ? options.find((entry) => entry.value === project)?.label ?? "This project" : null;
  const label = list && choice ? choiceLabel(list, choice) : null;
  const tooOld = connection.status === "connected" && connection.protocol < ORBIT_SETUP_PROTOCOL;

  if (desktop === undefined) return <Screen><Header back title="New Orbit" /></Screen>;
  if (!client || !desktop) return <Screen><Header back title="New Orbit" /><EmptyState title="This computer isn't paired any more" body="Pair it again from Code to make Orbits on it." /></Screen>;

  const make = async () => {
    setBusy(true);
    haptic("press");
    try {
      const orbit = await createOrbit(client, { name: name.trim(), picture, ...(job.trim() ? { job: job.trim() } : {}), ...(project ? { projectId: project } : {}), ...newThreadModel(list, choice) });
      router.replace(orbitHref(desktopId, orbit.id));
    } catch (problem) {
      haptic("error");
      toastError("Couldn't make the Orbit", problem);
      setBusy(false);
    }
  };

  return (
    <Screen>
      <Header back title="New Orbit" subtitle={`On ${desktop.desktopName}`} />
      <ConnectionNotice client={client} />
      {tooOld ? <EmptyState title="Update Phaseo on this computer" body={`Making Orbits from your phone needs a newer Phaseo for desktop on ${desktop.desktopName}.`} /> : (
        <KeyboardAvoidingView behavior="padding" style={{ flex: 1 }}>
          <ScrollView contentContainerClassName="pb-10" keyboardShouldPersistTaps="handled">
            <View className="items-center gap-3 px-4 pt-4">
              <OrbitPicture picture={shownPicture(picture)} size={64} />
              <PicturePicker value={picture} onChange={setPicture} />
            </View>
            <Section title="Name">
              <View className="px-4"><TextField value={name} onChangeText={setName} placeholder="Postie, Scout, Builder…" maxLength={phoneLimits.orbitNameChars} accessibilityLabel="Name" /></View>
            </Section>
            <Section title="Job" description="What it looks after. Leave it empty to tell it in its chat.">
              <View className="px-4"><TextField value={job} onChangeText={setJob} placeholder="Look after my inbox and tell me what matters" multiline maxLength={phoneLimits.orbitJobChars} accessibilityLabel="Job" /></View>
            </Section>
            <Section>
              <Row title="Project" value={projectName ?? "None"} chevron onPress={() => setSheet("project")} />
              <Row title="Model" value={label ? [label.model, label.effort].filter(Boolean).join(", ") : "The computer's default"} chevron onPress={() => { if (list && choice) setSheet("model"); }} last />
            </Section>
            <View className="mt-6 px-4">
              <Button label="Make Orbit" disabled={busy || !name.trim() || connection.status !== "connected"} loading={busy} onPress={() => void make()} />
              <Text variant="caption" className="mt-2">{`It runs on ${desktop.desktopName}, with that computer's sign-ins and tools, while Phaseo is open there.`}</Text>
            </View>
          </ScrollView>
        </KeyboardAvoidingView>
      )}
      <OptionSheet open={sheet === "project"} title="Project" value={project ?? NO_PROJECT} options={[{ value: NO_PROJECT, label: "None" }, ...options]} onChange={(value) => { setProject(value === NO_PROJECT ? null : value); setPicked(null); }} onClose={() => setSheet(null)} />
      {list && choice ? <DesktopModelSheet list={list} choice={choice} onChoose={setPicked} open={sheet === "model"} onClose={() => setSheet(null)} /> : null}
    </Screen>
  );
}

/** An emoji and a colour, as the computer's Orbit pictures are drawn. */
export function PicturePicker({ value, onChange }: { value: PhoneOrbitPictureInput; onChange(picture: PhoneOrbitPictureInput): void }) {
  return (
    <View className="gap-3">
      <View className="flex-row flex-wrap justify-center gap-1.5">
        {ORBIT_EMOJI.map((emoji) => {
          const selected = value.kind === "emoji" && value.emoji === emoji;
          return (
            <Pressable key={emoji} accessibilityRole="button" accessibilityLabel={`Picture ${emoji}`} accessibilityState={{ selected }} onPress={() => onChange({ kind: "emoji", emoji, color: value.color })}
              className={cn("size-10 items-center justify-center rounded-md", selected ? "bg-accent" : "active:bg-accent")}>
              <Text className="text-xl">{emoji}</Text>
            </Pressable>
          );
        })}
      </View>
      <View className="flex-row flex-wrap justify-center gap-2">
        {ORBIT_COLORS.map((color) => {
          const selected = value.color === color;
          return (
            <Pressable key={color} accessibilityRole="button" accessibilityLabel={`Colour ${color}`} accessibilityState={{ selected }} onPress={() => onChange({ ...value, color })}
              className={cn("size-8 items-center justify-center rounded-md border-2", selected ? "border-foreground" : "border-transparent")}>
              <View style={{ width: 20, height: 20, borderRadius: 5, backgroundColor: orbitPictureColors[color] }} />
            </Pressable>
          );
        })}
      </View>
    </View>
  );
}
