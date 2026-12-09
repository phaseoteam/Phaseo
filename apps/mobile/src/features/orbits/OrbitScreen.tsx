import { useRouter } from "expo-router";
import { AlarmClock, MessageSquare, Pause, Play, Reply, X } from "lucide-react-native";
import { useState } from "react";
import { ScrollView, View } from "react-native";
import { KeyboardAvoidingView } from "react-native-keyboard-controller";
import { Badge, Button, EmptyState, Header, IconButton, Screen, Section, SkeletonRows, Text, TextField, showActions, toastError } from "@/components/ui";
import { ConnectionNotice } from "@/features/desktops/CodeThreadList";
import { clientFor } from "@/features/desktops/connections";
import type { PhoneOrbit, PhoneOrbitRequest } from "@/features/desktops/protocol";
import { desktopChatHref } from "@/features/desktops/routes";
import { useDesktops } from "@/features/desktops/store";
import { useDesktopOrbits, useOrbitDetail } from "./hooks";
import { OrbitSetup, OrbitsOffline } from "./OrbitSetup";
import { OrbitPicture } from "./OrbitPicture";
import { orbitStatusLine, quickAnswers, snoozeChoices } from "./orbitModel";

type Act = ReturnType<typeof useDesktopOrbits>["act"];

/**
 * One Orbit, from the phone: what it's doing, its job and plan, and its open requests, each answered in one tap (its
 * options, Approve, Allow) or in your own words, snoozed or dismissed. Its chat opens as the computer's thread it is.
 * From protocol 11 its setup is here too (OrbitSetup): job, instructions, name and picture, memory, watches, webhook.
 */
export function OrbitScreen({ desktopId, orbitId }: { desktopId: string; orbitId: string }) {
  const router = useRouter();
  const desktop = useDesktops()?.find((value) => value.desktopId === desktopId) ?? null;
  const client = desktop ? clientFor(desktop) : null;
  const orbits = useDesktopOrbits(client);
  const orbit = orbits.state === "ready" ? orbits.orbits.find((value) => value.id === orbitId) : undefined;
  const detail = useOrbitDetail(client, orbitId);
  const [busy, setBusy] = useState(false);
  const toggle = async () => {
    if (!orbit) return;
    setBusy(true);
    try { await orbits.act(orbit.id, orbit.status === "paused" ? "resume" : "pause"); }
    catch (error) { toastError(orbit.status === "paused" ? "Couldn't resume" : "Couldn't pause", error); }
    finally { setBusy(false); }
  };

  return (
    <Screen>
      <Header
        back
        title={orbit?.name ?? "Orbit"}
        subtitle={orbit ? orbitStatusLine(orbit) : desktop?.desktopName ?? null}
        leading={orbit ? <OrbitPicture picture={orbit.picture} size={30} /> : null}
        right={orbit ? <IconButton icon={orbit.status === "paused" ? Play : Pause} label={orbit.status === "paused" ? `Resume ${orbit.name}` : `Pause ${orbit.name}`} onPress={() => { if (!busy) void toggle(); }} /> : null}
      />
      {client ? <ConnectionNotice client={client} /> : null}
      {client && desktop ? <OrbitsOffline client={client} desktopName={desktop.desktopName} /> : null}
      {!desktop ? <EmptyState title="This computer isn't paired any more" body="Pair it again from Code to see its Orbits." /> : null}
      {desktop && orbits.state === "loading" ? <SkeletonRows count={4} /> : null}
      {desktop && orbits.state === "error" ? <EmptyState title="Couldn't read this Orbit" body={orbits.message} action="Try again" onAction={orbits.reload} /> : null}
      {desktop && orbits.state === "unsupported" ? <EmptyState title="Update Phaseo on this computer" body="Orbits reach your phone in a newer Phaseo for desktop." /> : null}
      {desktop && orbits.state === "ready" && !orbit ? <EmptyState title="This Orbit is gone" body="It was archived or removed on the computer." /> : null}
      {desktop && orbit ? (
        <KeyboardAvoidingView behavior="padding" style={{ flex: 1 }}>
          <ScrollView contentContainerClassName="pb-10" keyboardShouldPersistTaps="handled">
            {orbit.requests.length ? (
              <Section title="Needs you">
                {orbit.requests.map((request) => <RequestCard key={request.id} orbit={orbit} request={request} act={orbits.act} />)}
              </Section>
            ) : null}
            {detail.orbit ? null : (
              <Section title="Job">
                <Text variant="body" className="px-4">{orbit.job || "No job yet. Tell it what to look after in its chat."}</Text>
              </Section>
            )}
            {orbit.plan.total ? (
              <Section title="Plan">
                <Text variant="body" className="px-4">{orbit.plan.done} of {orbit.plan.total} done</Text>
                {orbit.plan.current ? <Text variant="muted" className="mt-1 px-4">Now: {orbit.plan.current}</Text> : null}
              </Section>
            ) : null}
            <View className="mt-6 px-4">
              <Button label={`Open ${orbit.name}'s chat`} icon={MessageSquare} variant="outline" onPress={() => router.push(desktopChatHref(desktopId, orbit.chatId))} />
              <Text variant="caption" className="mt-2">Its chat is a thread on {desktop.desktopName}: message it there, and see what its workers report.</Text>
            </View>
            {detail.orbit ? <OrbitSetup orbit={detail.orbit} change={detail.change} act={orbits.act} onArchived={() => router.back()} /> : null}
          </ScrollView>
        </KeyboardAvoidingView>
      ) : null}
    </Screen>
  );
}

/** One request: what it asks, then its one-tap answers, Reply (your own words), Snooze and Dismiss. */
function RequestCard({ orbit, request, act }: { orbit: PhoneOrbit; request: PhoneOrbitRequest; act: Act }) {
  const answers = quickAnswers(request);
  const [replying, setReplying] = useState(answers.length === 0);
  const [reply, setReply] = useState("");
  const [busy, setBusy] = useState(false);
  const run = async (what: string, action: Parameters<Act>[1], fields: Parameters<Act>[2]) => {
    setBusy(true);
    try { await act(orbit.id, action, { requestId: request.id, ...fields }); }
    catch (error) { toastError(what, error); setBusy(false); }
  };
  const snooze = () => showActions({
    title: "Snooze until",
    actions: snoozeChoices(new Date()).map((choice) => ({ key: choice.label, label: choice.label, onPress: () => void run("Couldn't snooze", "snooze", { until: choice.until }) })),
  });
  return (
    <View className="mx-4 mb-3 mt-2 gap-2 border-b border-border pb-3">
      <View className="flex-row items-start gap-2">
        <Text variant="heading" className="flex-1">{request.title}</Text>
        {request.kind === "fyi" ? <Badge label="For you" /> : null}
      </View>
      {request.detail ? <Text variant="muted" numberOfLines={8}>{request.detail}</Text> : null}
      {request.url ? <Text variant="caption" numberOfLines={1}>{request.url}</Text> : null}
      {answers.length ? (
        <View className="flex-row flex-wrap gap-2">
          {answers.map((answer) => (
            <Button key={answer.label} label={answer.label} size="sm" variant={answer.primary ? "primary" : "outline"} disabled={busy} onPress={() => void run("Couldn't answer", "answer", { answer: answer.answer })} />
          ))}
        </View>
      ) : null}
      {replying ? (
        <View className="gap-2">
          <TextField value={reply} onChangeText={setReply} placeholder={`Reply to ${orbit.name}`} multiline editable={!busy} />
          <Button label="Send reply" size="sm" className="self-start" disabled={busy || !reply.trim()} onPress={() => void run("Couldn't send the reply", "answer", { answer: reply.trim() })} />
        </View>
      ) : null}
      <View className="flex-row gap-1">
        {!replying ? <Button label="Reply" icon={Reply} size="sm" variant="ghost" disabled={busy} onPress={() => setReplying(true)} /> : null}
        <Button label="Snooze" icon={AlarmClock} size="sm" variant="ghost" disabled={busy} onPress={snooze} />
        <Button label="Dismiss" icon={X} size="sm" variant="ghost" disabled={busy} onPress={() => void run("Couldn't dismiss", "dismiss", {})} />
      </View>
    </View>
  );
}
