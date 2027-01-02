import * as Clipboard from "expo-clipboard";
import { Archive, Copy, Star, X } from "lucide-react-native";
import { useState } from "react";
import { View } from "react-native";
import { Button, IconButton, Row, Section, Switch, Text, TextField, confirm, toast, toastError } from "@/components/ui";
import type { DesktopClient } from "@/features/desktops/client";
import { useConnection } from "@/features/desktops/connections";
import { phoneLimits, type PhoneOrbitDetail, type PhoneOrbitPictureInput } from "@/features/desktops/protocol";
import type { useDesktopOrbits, useOrbitDetail } from "./hooks";
import { PicturePicker } from "./NewOrbitScreen";
import { colorName } from "./orbitModel";

type Act = ReturnType<typeof useDesktopOrbits>["act"];
type Change = ReturnType<typeof useOrbitDetail>["change"];

/**
 * An Orbit's setup from the phone (protocol 11), as its details panel on the computer has it: its job and standing
 * instructions, name and picture, memory, what wakes it, its webhook address, alerts, primary and archive.
 */
export function OrbitSetup({ orbit, change, act, onArchived }: { orbit: PhoneOrbitDetail; change: Change; act: Act; onArchived(): void }) {
  const run = async (what: string, work: () => Promise<unknown>) => { try { await work(); } catch (error) { toastError(what, error); } };
  const [remembering, setRemembering] = useState("");
  const [picturing, setPicturing] = useState(false);
  const picture: PhoneOrbitPictureInput = orbit.picture.kind === "emoji" ? { kind: "emoji", emoji: orbit.picture.emoji, color: colorName(orbit.picture.color) } : { kind: "icon", icon: orbit.picture.icon, color: colorName(orbit.picture.color) };
  return (
    <>
      <Section title="Job">
        <EditableText value={orbit.job} empty="No job yet. Tell it one here or in its chat." max={phoneLimits.orbitJobChars} label="Job" onSave={(job) => run("Couldn't save the job", () => change({ job }))} />
      </Section>
      <Section title="Standing instructions" description="Read at the start of every session.">
        <EditableText value={orbit.instructions} empty="None" max={phoneLimits.orbitInstructionsChars} label="Standing instructions" onSave={(instructions) => run("Couldn't save the instructions", () => change({ instructions }))} />
      </Section>
      <Section title="Name and picture">
        <EditableText value={orbit.name} empty="" max={phoneLimits.orbitNameChars} label="Name" required onSave={(name) => run("Couldn't rename it", () => change({ name }))} />
        {picturing ? <View className="mt-3 px-4"><PicturePicker value={picture} onChange={(next) => void run("Couldn't change the picture", () => change({ picture: next }))} /></View> : null}
        <View className="mt-2 px-4"><Button label={picturing ? "Done" : "Change picture"} size="sm" variant="ghost" className="self-start" onPress={() => setPicturing(!picturing)} /></View>
      </Section>
      <Section title="Memory" description={orbit.memory.length ? "What it keeps between sessions. It adds to this itself." : "Nothing yet. It adds what it learns, or add something here."}>
        {orbit.memory.map((item, index) => (
          <Row key={item.id} title={item.text} numberOfLines={4} last={index === orbit.memory.length - 1}
            trailing={<IconButton icon={X} label="Forget this" onPress={() => void run("Couldn't forget it", () => act(orbit.id, "forget", { memoryId: item.id }))} />} />
        ))}
        <View className="mt-2 flex-row items-end gap-2 px-4">
          <View className="flex-1"><TextField value={remembering} onChangeText={setRemembering} placeholder="Something it should remember" multiline maxLength={phoneLimits.orbitMemoryChars} accessibilityLabel="New memory" /></View>
          <Button label="Add" size="sm" disabled={!remembering.trim()} onPress={() => void run("Couldn't add it", async () => { await act(orbit.id, "remember", { text: remembering.trim() }); setRemembering(""); })} />
        </View>
      </Section>
      <Section title="What wakes it" description={orbit.watches.length ? undefined : "Nothing yet. Ask it in its chat, such as \"tell me when a new invoice arrives\"."}>
        {orbit.watches.map((watch, index) => (
          <Row key={watch.id} title={watch.label} subtitle={watch.problem ?? watch.note ?? null} numberOfLines={2} last={index === orbit.watches.length - 1}
            trailing={<IconButton icon={X} label="Stop watching" onPress={() => void run("Couldn't stop watching", () => act(orbit.id, "unwatch", { watchId: watch.id }))} />} />
        ))}
      </Section>
      {orbit.webhook ? (
        <Section title="Webhook address" description={orbit.webhook.lastAt ? `Last webhook ${new Date(orbit.webhook.lastAt).toLocaleString()}.` : "Nothing received yet."}>
          <Row title={orbit.webhook.url} numberOfLines={1} onPress={() => void Clipboard.setStringAsync(orbit.webhook!.url).then(() => toast("Copied the webhook address"))}
            trailing={<IconButton icon={Copy} label="Copy the webhook address" onPress={() => void Clipboard.setStringAsync(orbit.webhook!.url).then(() => toast("Copied the webhook address"))} />} />
          <View className="px-4"><Button label="Remove the address" size="sm" variant="ghost" className="self-start" onPress={() => void run("Couldn't remove it", () => act(orbit.id, "remove_webhook"))} /></View>
        </Section>
      ) : null}
      <Section title="Settings">
        <Row title="Alerts" subtitle="Tell this phone when it needs you" trailing={<Switch accessibilityLabel="Alerts" value={orbit.notify} onValueChange={(notify) => void run("Couldn't change alerts", () => change({ notify }))} />} />
        {!orbit.primary ? <Row title="Make primary" subtitle="The Orbit that checks in and coordinates the others" icon={Star} onPress={() => void run("Couldn't make it primary", () => act(orbit.id, "make_primary"))} /> : null}
        <Row title="Archive" icon={Archive} destructive last onPress={() => void (async () => {
          if (!await confirm({ title: `Archive ${orbit.name}?`, body: "It stops, keeping its chat, memory and setup. You can bring it back from Orbits on the computer.", confirmLabel: "Archive", destructive: true })) return;
          await run("Couldn't archive it", async () => { await act(orbit.id, "archive"); onArchived(); });
        })()} />
      </Section>
    </>
  );
}

/** Text shown as it is, with Edit to change it in place. */
function EditableText({ value, empty, max, label, required, onSave }: { value: string; empty: string; max: number; label: string; required?: boolean; onSave(value: string): Promise<unknown> }) {
  const [draft, setDraft] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  if (draft === null) {
    return (
      <View className="gap-1 px-4">
        <Text variant={value ? "body" : "muted"}>{value || empty}</Text>
        <Button label="Edit" size="sm" variant="ghost" className="-ml-2 self-start" accessibilityLabel={`Edit ${label.toLowerCase()}`} onPress={() => setDraft(value)} />
      </View>
    );
  }
  return (
    <View className="gap-2 px-4">
      <TextField value={draft} onChangeText={setDraft} multiline={max > 200} maxLength={max} autoFocus accessibilityLabel={label} />
      <View className="flex-row gap-2">
        <Button label="Save" size="sm" disabled={saving || (required && !draft.trim()) || draft === value} loading={saving} onPress={() => void (async () => { setSaving(true); await onSave(draft.trim()); setSaving(false); setDraft(null); })()} />
        <Button label="Cancel" size="sm" variant="ghost" disabled={saving} onPress={() => setDraft(null)} />
      </View>
    </View>
  );
}

/** While the computer can't be reached: what its Orbits do meanwhile, beside the connection notice. */
export function OrbitsOffline({ client, desktopName }: { client: DesktopClient; desktopName: string }) {
  const connection = useConnection(client);
  if (connection.status !== "offline") return null;
  return <Text variant="caption" className="mx-4 mb-3">{`Orbits run on ${desktopName} while Phaseo is open there. Until it's back, they wait: what they ask, and events and webhooks for them, are there when it returns.`}</Text>;
}
