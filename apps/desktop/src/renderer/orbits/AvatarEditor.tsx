import { useMemo, useState } from "react";
import { Check } from "lucide-react";
import { DynamicIcon, type IconName } from "lucide-react/dynamic";
import { orbitAvatarOf, orbitColors, type OrbitAvatar as Avatar, type OrbitColor } from "../../shared/orbits";
import { firstEmoji, searchProjectIcons } from "../components/ProjectIcon";
import { ScrollArea } from "../components/ui/scroll-area";
import { cn } from "../lib/utils";
import { OrbitAvatar } from "./OrbitAvatar";

const colorNames: Record<OrbitColor, string> = { blue: "Blue", violet: "Violet", pink: "Pink", red: "Red", orange: "Orange", amber: "Amber", green: "Green", teal: "Teal", slate: "Slate" };
/** Icons that suit a teammate's job, shown until the person searches all of Lucide. */
const suggestedIcons = ["orbit", "mail", "inbox", "calendar", "newspaper", "search", "chart-line", "file-text", "pen-line", "megaphone", "shopping-cart", "plane", "heart-pulse", "shield-check", "rocket", "code-xml", "bug", "brain", "bot", "compass", "telescope", "graduation-cap", "music", "camera"];
const suggestedEmojis = ["🪐", "📬", "📅", "📰", "🔎", "📈", "📝", "📣", "🛒", "✈️", "🩺", "🛡️", "🚀", "💻", "🐛", "🧠", "🤖", "🧭", "🔭", "🎓", "🎵", "📸", "🌱", "☕"];
const label = (name: string) => name.split("-").map(part => part.charAt(0).toUpperCase() + part.slice(1)).join(" ");

/** An Orbit's picture: any Lucide icon (searchable) or any emoji, on one of the Orbit colours. */
export function AvatarEditor({ value: raw, onChange, disabled }: { value?: Avatar; onChange: (value: Avatar) => void; disabled?: boolean }) {
	const value = orbitAvatarOf(raw);
	const [mode, setMode] = useState<Avatar["kind"]>(value.kind);
	const [query, setQuery] = useState(""), [pasted, setPasted] = useState("");
	const icons = useMemo(() => query.trim() ? searchProjectIcons(query) : suggestedIcons, [query]);
	const tile = "grid size-8 place-items-center rounded-md border border-transparent outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring disabled:opacity-50";
	return <div className="flex flex-col gap-2.5">
		<div className="flex items-center gap-3">
			<OrbitAvatar avatar={value} className="size-12 rounded-xl" />
			<div role="tablist" aria-label="Picture" className="flex w-fit gap-0.5 rounded-md bg-muted/70 p-0.5">
				{(["icon", "emoji"] as const).map(kind => <button key={kind} type="button" role="tab" aria-selected={mode === kind} disabled={disabled} onClick={() => setMode(kind)}
					className={cn("h-6 rounded-[5px] px-2.5 text-xs font-medium text-muted-foreground hover:text-foreground", mode === kind && "bg-background text-foreground shadow-sm")}>{kind === "icon" ? "Icon" : "Emoji"}</button>)}
			</div>
		</div>
		<div role="radiogroup" aria-label="Colour" className="flex flex-wrap gap-1.5">
			{(Object.keys(orbitColors) as OrbitColor[]).map(color => <button key={color} type="button" role="radio" aria-checked={value.color === color} aria-label={colorNames[color]} title={colorNames[color]} disabled={disabled}
				onClick={() => onChange({ ...value, color })} style={{ backgroundColor: orbitColors[color] }}
				className={cn("grid size-5 place-items-center rounded-full text-white outline-none focus-visible:ring-2 focus-visible:ring-ring/60", value.color === color && "ring-2 ring-foreground/70 ring-offset-1 ring-offset-background")}>{value.color === color && <Check className="size-3" />}</button>)}
		</div>
		{mode === "icon" ? <>
			<input type="search" aria-label="Search Lucide icons" placeholder="Search all Lucide icons" value={query} disabled={disabled} onChange={event => setQuery(event.target.value)}
				className="h-7 rounded-md border border-input bg-transparent px-2 text-xs outline-none placeholder:text-muted-foreground focus:border-ring" />
			<ScrollArea className="max-h-40">
				<div role="radiogroup" aria-label="Icon" className="grid grid-cols-[repeat(auto-fill,2rem)] gap-0.5 p-0.5">{icons.map(name => <button key={name} type="button" role="radio" aria-label={label(name)} title={label(name)} aria-checked={value.kind === "icon" && value.icon === name} disabled={disabled}
					onClick={() => onChange({ kind: "icon", icon: name, color: value.color })} style={{ color: orbitColors[value.color] }} className={cn(tile, value.kind === "icon" && value.icon === name && "border-border bg-accent")}>
					<DynamicIcon name={name as IconName} className="size-4" />
				</button>)}</div>
				{!icons.length && <p className="py-4 text-center text-xs text-muted-foreground">No icons found.</p>}
			</ScrollArea>
		</> : <>
			<div role="radiogroup" aria-label="Emoji" className="grid grid-cols-[repeat(auto-fill,2rem)] gap-0.5 p-0.5">{suggestedEmojis.map(emoji => <button key={emoji} type="button" role="radio" aria-label={emoji} aria-checked={value.kind === "emoji" && value.emoji === emoji} disabled={disabled}
				onClick={() => onChange({ kind: "emoji", emoji, color: value.color })} className={cn(tile, "text-lg", value.kind === "emoji" && value.emoji === emoji && "border-border bg-accent")}>{emoji}</button>)}</div>
			<input aria-label="Any emoji" placeholder="Or paste any emoji" value={pasted} disabled={disabled}
				onChange={event => { setPasted(event.target.value); const emoji = firstEmoji(event.target.value); if (emoji) onChange({ kind: "emoji", emoji, color: value.color }); }}
				className="h-7 rounded-md border border-input bg-transparent px-2 text-xs outline-none placeholder:text-muted-foreground focus:border-ring" />
		</>}
	</div>;
}

const pick = <T,>(values: readonly T[]) => values[Math.floor(Math.random() * values.length)];
/** A fresh Orbit's picture: a suggested icon on a random colour. */
export function randomAvatar(): Avatar {
	return { kind: "icon", icon: pick(suggestedIcons), color: pick(Object.keys(orbitColors) as OrbitColor[]) };
}
