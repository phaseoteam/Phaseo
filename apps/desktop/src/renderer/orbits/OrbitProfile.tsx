import { useEffect, useState } from "react";
import { Check, ChevronDown, Plus, X } from "lucide-react";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "../components/ui/dropdown-menu";
import { checkInLabel, orbitAutonomies, orbitCadences, orbitLengths, orbitLimits, orbitRuleBehaviours, orbitTones, type Orbit, type OrbitAutonomy, type OrbitCadence, type OrbitLength, type OrbitPersonality, type OrbitRule, type OrbitRuleBehaviour, type OrbitTone } from "../../shared/orbits";
import { Button } from "../components/ui/button";
import { Input } from "../components/ui/input";
import { Textarea } from "../components/ui/textarea";
import { Switch } from "../components/ui/switch";
import { cn } from "../lib/utils";
import { useCompanion, type useOrbits } from "./orbitsData";

type Run = ReturnType<typeof useOrbits>["run"];

export const toneNames: Record<OrbitTone, string> = { friendly: "Friendly", direct: "Direct", playful: "Playful", formal: "Formal", calm: "Calm" };
const lengthNames: Record<OrbitLength, string> = { brief: "Brief", balanced: "Balanced", detailed: "Detailed" };
const autonomyNames: Record<OrbitAutonomy, { label: string; detail: string }> = {
	"ask-often": { label: "Ask often", detail: "Checks with you before changing anything shared." },
	balanced: { label: "Balanced", detail: "Goes ahead when it's clear; asks about anything risky." },
	independent: { label: "Independent", detail: "Asks only for access, secrets, money or your rules." },
};
const behaviourNames: Record<OrbitRuleBehaviour, string> = { act: "Do it without asking", ask: "Ask first", handoff: "Hand it to me" };
const cadenceNames: Record<OrbitCadence, string> = { off: "Off", daily: "Every day", weekdays: "Weekdays", weekly: "Weekly" };
const dayNames = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

/** A small menu button for one of a few values. */
function Picker<T extends string | number>({ label, values, name, value, onChange, className }: { label: string; values: readonly T[]; name: (value: T) => string; value: T; onChange: (value: T) => void; className?: string }) {
	return <DropdownMenu>
		<DropdownMenuTrigger render={<button type="button" aria-label={label} className={cn("flex h-7 shrink-0 items-center gap-1 rounded-md border border-border px-2 text-xs hover:bg-muted", className)} />}>{name(value)}<ChevronDown className="size-3 text-muted-foreground" /></DropdownMenuTrigger>
		<DropdownMenuContent align="end" className="w-48">{values.map(item => <DropdownMenuItem key={item} onClick={() => onChange(item)}>{name(item)}{item === value && <Check className="ml-auto" />}</DropdownMenuItem>)}</DropdownMenuContent>
	</DropdownMenu>;
}

/** A row of mutually exclusive buttons. */
function Segments<T extends string>({ label, values, names, value, onChange }: { label: string; values: readonly T[]; names: Record<T, string>; value: T; onChange: (value: T) => void }) {
	return <div role="radiogroup" aria-label={label} className="flex flex-wrap gap-1">
		{values.map(item => <button key={item} type="button" role="radio" aria-checked={value === item} onClick={() => onChange(item)}
			className={cn("h-7 rounded-md border border-border px-2.5 text-xs hover:bg-muted", value === item && "border-primary bg-primary/10 text-foreground")}>{names[item]}</button>)}
	</div>;
}

/** How the Orbit talks: tone, length, emoji and anything else in the person's words. Changes reach it on its next turn. */
export function PersonalityEditor({ orbit, run }: { orbit: Orbit; run: Run }) {
	const current: OrbitPersonality = orbit.personality ?? { tone: "friendly", length: "balanced", emoji: false };
	const [custom, setCustom] = useState(current.custom ?? "");
	useEffect(() => setCustom(orbit.personality?.custom ?? ""), [orbit.id, orbit.personality?.custom]);
	const save = (change: Partial<OrbitPersonality>) => { const next = { ...current, ...change }; if (!next.custom) delete next.custom; void run({ type: "update", id: orbit.id, personality: next }); };
	return <div className="flex flex-col gap-2.5 px-2 pb-1">
		<Segments label="Tone" values={orbitTones} names={toneNames} value={current.tone} onChange={tone => save({ tone })} />
		<Segments label="Reply length" values={orbitLengths} names={lengthNames} value={current.length} onChange={length => save({ length })} />
		<label className="flex items-center gap-2 text-xs"><Switch checked={current.emoji} onCheckedChange={emoji => save({ emoji })} />Emoji</label>
		<Textarea value={custom} rows={3} maxLength={orbitLimits.personality} className="text-xs" placeholder="In your words, such as: talk like a pit-lane engineer; call me Dan." onChange={event => setCustom(event.target.value)} />
		{custom.trim() !== (current.custom ?? "") && <div className="flex gap-1"><Button size="xs" onClick={() => save({ custom: custom.trim() || undefined })}>Save</Button><Button size="xs" variant="ghost" onClick={() => setCustom(current.custom ?? "")}>Cancel</Button></div>}
	</div>;
}

/** How readily it acts, and the person's rules for kinds of action (do it, ask first, hand it to me). */
export function BehaviourEditor({ orbit, run }: { orbit: Orbit; run: Run }) {
	const autonomy = orbit.autonomy ?? "balanced";
	const rules = orbit.rules ?? [];
	const [action, setAction] = useState("");
	const [behaviour, setBehaviour] = useState<OrbitRuleBehaviour>("ask");
	const saveRules = (next: OrbitRule[]) => void run({ type: "update", id: orbit.id, rules: next });
	const add = () => { const value = action.trim(); if (!value || rules.length >= orbitLimits.rules) return; saveRules([...rules, { id: crypto.randomUUID().slice(0, 8), action: value, behaviour }]); setAction(""); };
	return <div className="flex flex-col gap-3 px-2 pb-1">
		<div className="flex flex-col gap-1">
			{orbitAutonomies.map(value => <button key={value} type="button" role="radio" aria-checked={autonomy === value} onClick={() => void run({ type: "update", id: orbit.id, autonomy: value })}
				className={cn("flex flex-col items-start rounded-md border border-transparent px-2 py-1.5 text-left hover:bg-muted", autonomy === value && "border-border bg-muted/60")}>
				<span className="text-xs font-semibold">{autonomyNames[value].label}</span><span className="text-2xs text-muted-foreground">{autonomyNames[value].detail}</span>
			</button>)}
		</div>
		<div className="flex flex-col gap-1">
			<span className="text-xs font-semibold">Rules</span>
			{rules.map(rule => <div key={rule.id} className="group flex items-start gap-2 rounded-md px-1 py-1 hover:bg-accent/40">
				<span className="min-w-0 flex-1 text-xs leading-snug">{rule.action}</span>
				<Picker label={`What to do for ${rule.action}`} values={orbitRuleBehaviours} name={value => behaviourNames[value]} value={rule.behaviour} className="h-6 text-2xs" onChange={next => saveRules(rules.map(item => item.id === rule.id ? { ...item, behaviour: next } : item))} />
				<button type="button" aria-label="Remove rule" onClick={() => saveRules(rules.filter(item => item.id !== rule.id))} className="grid size-6 shrink-0 place-items-center rounded-md text-muted-foreground opacity-0 group-hover:opacity-100 hover:bg-muted focus-visible:opacity-100"><X className="size-3" /></button>
			</div>)}
			{!rules.length && <p className="px-1 text-2xs text-muted-foreground">Describe an action in plain words, such as "Sending an email", "Buying anything" or "Merging a pull request", and choose what it does.</p>}
			{rules.length < orbitLimits.rules && <div className="flex flex-col gap-1 pt-1">
				<Input value={action} maxLength={orbitLimits.rule} placeholder="When it wants to…" className="h-7 text-xs" onChange={event => setAction(event.target.value)} onKeyDown={event => { if (event.key === "Enter") { event.preventDefault(); add(); } }} />
				<div className="flex items-center gap-1">
					<Picker label="What it does" values={orbitRuleBehaviours} name={value => behaviourNames[value]} value={behaviour} onChange={setBehaviour} />
					<Button size="xs" variant="ghost" disabled={!action.trim()} onClick={add}><Plus />Add rule</Button>
				</div>
			</div>}
			<p className="px-1 pt-1 text-2xs text-muted-foreground">Rules are part of its instructions on every turn; the most careful matching rule wins. Use the message box's permission setting for a hard limit.</p>
		</div>
	</div>;
}

/** A regular check-in, alerts when it asks for something, and the floating companion. */
export function CheckInEditor({ orbit, run }: { orbit: Orbit; run: Run }) {
	const checkIn = orbit.checkIn ?? { cadence: "off" as const, time: "09:00" };
	const [companion, setCompanion] = useCompanion();
	const save = (change: Partial<typeof checkIn>) => { const next = { ...checkIn, ...change }; void run({ type: "update", id: orbit.id, checkIn: { cadence: next.cadence, time: next.time, ...next.cadence === "weekly" ? { day: next.day ?? 1 } : {} } }); };
	const showing = companion.awake && companion.orbitId === orbit.id;
	return <div className="flex flex-col gap-3 px-2 pb-1">
		<div className="flex flex-col gap-1.5">
			<span className="text-xs font-semibold">Check-in</span>
			<Segments label="Check-in" values={orbitCadences} names={cadenceNames} value={checkIn.cadence} onChange={cadence => save({ cadence })} />
			{checkIn.cadence !== "off" && <div className="flex items-center gap-1.5">
				{checkIn.cadence === "weekly" && <Picker label="Day" values={[1, 2, 3, 4, 5, 6, 0]} name={day => dayNames[day]} value={checkIn.day ?? 1} onChange={day => save({ day })} />}
				<input type="time" aria-label="Time" value={checkIn.time} onChange={event => { if (/^\d\d:\d\d$/.test(event.target.value)) save({ time: event.target.value }); }} className="h-7 rounded-md border border-border bg-background px-1.5 text-xs" />
			</div>}
			<span className="text-2xs text-muted-foreground">{checkIn.cadence === "off" ? "It reports when something needs you." : `${checkInLabel(checkIn)}: a short update on what moved and what needs you. It keeps this as a scheduled task.`}</span>
		</div>
		<label className="flex items-start gap-2 text-xs"><Switch checked={orbit.notify !== false} onCheckedChange={notify => void run({ type: "update", id: orbit.id, notify })} /><span>Alert me when it needs me<span className="block text-2xs text-muted-foreground">A desktop notification, or a toast while Phaseo is open.</span></span></label>
		<label className="flex items-start gap-2 text-xs"><Switch checked={showing} onCheckedChange={on => setCompanion(on ? { awake: true, orbitId: orbit.id } : { ...companion, awake: false })} /><span>Show as companion<span className="block text-2xs text-muted-foreground">It floats over the app and shows what it's doing.</span></span></label>
	</div>;
}
