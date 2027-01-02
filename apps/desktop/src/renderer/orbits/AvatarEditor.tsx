import { ChevronDown } from "lucide-react";
import { orbitAvatarOf, orbitColors, type OrbitAvatar as Avatar, type OrbitColor } from "../../shared/orbits";
import { IconEmojiPicker, type PictureColor } from "../components/IconEmojiPicker";
import { cn } from "../lib/utils";
import { OrbitAvatar } from "./OrbitAvatar";

const colorNames: Record<OrbitColor, string> = { blue: "Blue", violet: "Violet", pink: "Pink", red: "Red", orange: "Orange", amber: "Amber", green: "Green", teal: "Teal", slate: "Slate" };
const pictureColors: PictureColor[] = (Object.keys(orbitColors) as OrbitColor[]).map(value => ({ value, label: colorNames[value], css: orbitColors[value] }));
/** Icons a new Orbit starts with, one at random. */
const startingIcons = ["orbit", "mail", "calendar", "newspaper", "search", "chart-line", "file-text", "megaphone", "plane", "rocket", "compass", "telescope", "bot", "brain"];

/** An Orbit's picture: the tile opens the icon and emoji picker; the swatches beside it set its colour. */
export function AvatarEditor({ value: raw, onChange, disabled }: { value?: Avatar; onChange: (value: Avatar) => void; disabled?: boolean }) {
	const value = orbitAvatarOf(raw);
	return <div className="flex items-center gap-3">
		<IconEmojiPicker disabled={disabled} value={value.kind === "icon" ? { kind: "icon", icon: value.icon } : { kind: "emoji", emoji: value.emoji }} color={orbitColors[value.color]}
			colors={pictureColors} onColor={color => onChange({ ...value, color: color as OrbitColor })} onSelect={picked => onChange({ ...picked, color: value.color })}>
			<button type="button" aria-label="Choose an icon or emoji" title="Choose an icon or emoji" className="group relative shrink-0 rounded-xl outline-none focus-visible:ring-2 focus-visible:ring-ring/60 disabled:opacity-50">
				<OrbitAvatar avatar={value} className="size-12 rounded-xl transition-transform group-hover:scale-[1.04]" />
				<span className="absolute -right-1 -bottom-1 grid size-4 place-items-center rounded-full border border-border bg-popover text-muted-foreground shadow-sm"><ChevronDown className="size-3" /></span>
			</button>
		</IconEmojiPicker>
		<div className="flex min-w-0 flex-col gap-1.5">
			<div role="radiogroup" aria-label="Colour" className="flex flex-wrap gap-1.5">
				{pictureColors.map(option => <button key={option.value} type="button" role="radio" aria-checked={value.color === option.value} aria-label={option.label} title={option.label} disabled={disabled}
					onClick={() => onChange({ ...value, color: option.value as OrbitColor })} style={{ backgroundColor: option.css }}
					className={cn("size-5 rounded-full outline-none focus-visible:ring-2 focus-visible:ring-ring/60", value.color === option.value && "ring-2 ring-foreground/70 ring-offset-1 ring-offset-background")} />)}
			</div>
			<span className="text-2xs text-muted-foreground">Click the picture to choose any icon or emoji.</span>
		</div>
	</div>;
}

const pick = <T,>(values: readonly T[]) => values[Math.floor(Math.random() * values.length)];
/** A fresh Orbit's picture: one of a few starting icons on a random colour. */
export function randomAvatar(): Avatar {
	return { kind: "icon", icon: pick(startingIcons), color: pick(Object.keys(orbitColors) as OrbitColor[]) };
}
