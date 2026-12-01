import { useRef, useState, type ReactNode } from "react";
import { Check, Dices, ImageUp } from "lucide-react";
import { orbitAccessories, orbitBodies, orbitColors, orbitEyes, orbitImageLimit, orbitShapes, type OrbitAvatar as Avatar, type OrbitColor } from "../../shared/orbits";
import { Button } from "../components/ui/button";
import { cn } from "../lib/utils";
import { OrbitAvatar, orbitAccessoryNames, orbitBodyNames, orbitEyeNames, orbitShapeNames, type OrbitMood } from "./OrbitAvatar";

const colorNames: Record<OrbitColor, string> = { blue: "Blue", violet: "Violet", pink: "Pink", red: "Red", orange: "Orange", amber: "Amber", green: "Green", teal: "Teal", slate: "Slate" };
const pick = <T,>(values: readonly T[]) => values[Math.floor(Math.random() * values.length)];
/** A random character: a body, colour, eyes and, half the time, an accessory. */
export function randomCharacter(): Avatar {
	return { kind: "character", body: pick(orbitBodies), color: pick(Object.keys(orbitColors) as OrbitColor[]), eyes: pick(orbitEyes), accessory: Math.random() < 0.5 ? "none" : pick(orbitAccessories.filter(value => value !== "none")) };
}
type Style = "character" | "shape" | "image";
const styleOf = (avatar: Avatar): Style => avatar.kind === "character" ? "character" : avatar.kind === "image" ? "image" : "shape";

/** Shrinks a picked image to a 128-pixel square (centre-cropped) WebP data URL. */
async function squareImage(file: File) {
	const url = URL.createObjectURL(file);
	try {
		const image = new Image(); image.src = url; await image.decode();
		const side = Math.min(image.naturalWidth, image.naturalHeight), canvas = document.createElement("canvas");
		canvas.width = canvas.height = 128;
		canvas.getContext("2d")!.drawImage(image, (image.naturalWidth - side) / 2, (image.naturalHeight - side) / 2, side, side, 0, 0, 128, 128);
		return canvas.toDataURL("image/webp", 0.85);
	} finally { URL.revokeObjectURL(url); }
}

function Choice({ on, label, onClick, children, disabled }: { on: boolean; label: string; onClick: () => void; children: ReactNode; disabled?: boolean }) {
	return <button type="button" role="radio" aria-checked={on} aria-label={label} title={label} disabled={disabled} onClick={onClick}
		className={cn("grid size-9 place-items-center rounded-md outline-none hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring/40", on && "bg-muted ring-1 ring-border")}>{children}</button>;
}
function Row({ label, children }: { label: string; children: ReactNode }) {
	return <div className="flex flex-col gap-1"><span className="text-xs text-muted-foreground">{label}</span><div role="radiogroup" aria-label={label} className="flex flex-wrap gap-1">{children}</div></div>;
}

/**
 * Builds an Orbit's picture: a character from parts (body, colour, eyes, accessory), a simple shape, or an uploaded image.
 * The preview shows the character's moods so the person sees how it looks at work and when it needs them.
 */
export function AvatarEditor({ value, onChange, disabled }: { value: Avatar; onChange: (value: Avatar) => void; disabled?: boolean }) {
	const [style, setStyle] = useState<Style>(styleOf(value));
	const [error, setError] = useState("");
	const file = useRef<HTMLInputElement>(null);
	const color = value.color;
	const character = value.kind === "character" ? value : { kind: "character" as const, body: "blob" as const, color, eyes: "dots" as const, accessory: "none" as const };
	const shape = value.kind === undefined || value.kind === "shape" ? value : { shape: "orbit" as const, color };
	const setCharacter = (change: Partial<typeof character>) => onChange({ ...character, ...change });
	const choose = (next: Style) => { setStyle(next); setError(""); if (next === "character") onChange(character); else if (next === "shape") onChange(shape); else file.current?.click(); };
	const upload = async (picked?: File) => {
		if (!picked) return;
		setError("");
		try {
			const image = await squareImage(picked);
			if (image.length > orbitImageLimit) throw new Error("That image is too detailed. Try a simpler one.");
			onChange({ kind: "image", image, color }); setStyle("image");
		} catch (reason) { setError(reason instanceof Error ? reason.message : "That image could not be read."); }
	};
	const moods: OrbitMood[] = ["idle", "working", "waiting", "paused"];
	return <div className="flex flex-col gap-3">
		<div className="flex flex-wrap items-center gap-x-3 gap-y-2">
			<OrbitAvatar avatar={value} mood="idle" motion="all" className="size-16 rounded-xl" />
			{value.kind === "character" && <div className="flex gap-1.5" aria-label="How it looks at work">
				{moods.slice(1).map(mood => <span key={mood} className="flex flex-col items-center gap-0.5"><OrbitAvatar avatar={value} mood={mood} motion="all" className="size-9" /><span className="text-[10px] text-muted-foreground">{mood === "working" ? "Working" : mood === "waiting" ? "Needs you" : "Paused"}</span></span>)}
			</div>}
			<Button type="button" size="xs" variant="outline" className="ml-auto" disabled={disabled} onClick={() => { setStyle("character"); onChange(randomCharacter()); }}><Dices />Surprise me</Button>
		</div>
		<div role="tablist" aria-label="Picture style" className="flex w-fit gap-0.5 rounded-md bg-muted/70 p-0.5">
			{(["character", "shape", "image"] as const).map(value => <button key={value} type="button" role="tab" aria-selected={style === value} disabled={disabled} onClick={() => choose(value)}
				className={cn("flex h-6 items-center gap-1 rounded-[5px] px-2.5 text-xs font-medium text-muted-foreground hover:text-foreground", style === value && "bg-background text-foreground shadow-sm")}>{value === "character" ? "Character" : value === "shape" ? "Shape" : <><ImageUp className="size-3.5" />Upload</>}</button>)}
		</div>
		<input ref={file} type="file" accept="image/png,image/webp,image/jpeg" hidden onChange={event => { void upload(event.target.files?.[0]); event.target.value = ""; }} />
		{style === "character" && <>
			<Row label="Body">{orbitBodies.map(body => <Choice key={body} on={character.body === body} label={orbitBodyNames[body]} disabled={disabled} onClick={() => setCharacter({ body })}><OrbitAvatar avatar={{ ...character, body, accessory: "none" }} className="size-7" /></Choice>)}</Row>
			<Row label="Eyes">{orbitEyes.map(eyes => <Choice key={eyes} on={character.eyes === eyes} label={orbitEyeNames[eyes]} disabled={disabled} onClick={() => setCharacter({ eyes })}><OrbitAvatar avatar={{ ...character, eyes, accessory: "none" }} className="size-7" /></Choice>)}</Row>
			<Row label="Accessory">{orbitAccessories.map(accessory => <Choice key={accessory} on={character.accessory === accessory} label={orbitAccessoryNames[accessory]} disabled={disabled} onClick={() => setCharacter({ accessory })}><OrbitAvatar avatar={{ ...character, accessory }} className="size-7" /></Choice>)}</Row>
		</>}
		{style === "shape" && <Row label="Shape">{orbitShapes.map(value => <Choice key={value} on={shape.shape === value} label={orbitShapeNames[value]} disabled={disabled} onClick={() => onChange({ shape: value, color })}><OrbitAvatar avatar={{ shape: value, color }} className="size-6" /></Choice>)}</Row>}
		{style === "image" && <div className="flex items-center gap-2"><Button type="button" size="xs" variant="outline" disabled={disabled} onClick={() => file.current?.click()}><ImageUp />{value.kind === "image" ? "Choose another image" : "Choose an image"}</Button><span className="text-2xs text-muted-foreground">PNG, WebP or JPEG; cropped to a square.</span></div>}
		{style !== "image" && <div className="flex flex-col gap-1"><span className="text-xs text-muted-foreground">Colour</span><div role="radiogroup" aria-label="Colour" className="flex flex-wrap gap-1.5">
			{(Object.keys(orbitColors) as OrbitColor[]).map(next => <button key={next} type="button" role="radio" aria-checked={color === next} aria-label={colorNames[next]} title={colorNames[next]} disabled={disabled}
				onClick={() => onChange({ ...value, color: next } as Avatar)} style={{ backgroundColor: orbitColors[next] }}
				className={cn("grid size-6 place-items-center rounded-md text-white outline-none focus-visible:ring-2 focus-visible:ring-ring/60", color === next && "ring-2 ring-foreground/70 ring-offset-1 ring-offset-background")}>{color === next && <Check className="size-3.5" />}</button>)}
		</div></div>}
		{error && <p role="alert" className="text-xs text-destructive">{error}</p>}
	</div>;
}
