import type { ReactNode } from "react";
import { defaultOrbitAvatar, orbitColors, type OrbitAccessory, type OrbitAvatar as Avatar, type OrbitBody, type OrbitEyes, type OrbitShape } from "../../shared/orbits";
import { cn } from "../lib/utils";

/** What the Orbit is doing, which a character shows: floating and blinking, bobbing at work, tilting while it waits on you, asleep when paused. */
export type OrbitMood = "idle" | "working" | "waiting" | "paused" | "error";

/** Each simple shape, drawn white on the Orbit's colour in a 24-unit box. */
const shapes: Record<OrbitShape, ReactNode> = {
	orbit: <><circle cx="12" cy="12" r="2.6" fill="currentColor" /><ellipse cx="12" cy="12" rx="7.6" ry="3.4" transform="rotate(-30 12 12)" fill="none" stroke="currentColor" strokeWidth="1.8" /></>,
	circle: <circle cx="12" cy="12" r="6" fill="currentColor" />,
	square: <rect x="6.5" y="6.5" width="11" height="11" rx="2" fill="currentColor" />,
	diamond: <path d="M12 4.8 19.2 12 12 19.2 4.8 12Z" fill="currentColor" />,
	hexagon: <path d="M12 4.6 18.4 8.3v7.4L12 19.4l-6.4-3.7V8.3Z" fill="currentColor" />,
	triangle: <path d="M12 5.6 19 18H5Z" fill="currentColor" />,
	star: <polygon points="12,4.6 14.2,9.4 19.4,9.9 15.4,13.3 16.6,18.5 12,15.8 7.4,18.5 8.6,13.3 4.6,9.9 9.8,9.4" fill="currentColor" />,
};

const ink = "#1d2026";
/** Bodies in a 64-unit box; the face sits around (32, 34). */
const bodies: Record<OrbitBody, (fill: string) => ReactNode> = {
	blob: fill => <path d="M32 9c13 0 22 9.5 22 23 0 14-9.5 24-22 24S10 46 10 32C10 18.5 19 9 32 9Z" fill={fill} />,
	bean: fill => <path d="M19 15c9-9 28-7 33.5 6.5C58 35 51 51 37 55 23 59 9 51 8.5 37 8 28 12.5 21 19 15Z" fill={fill} />,
	cloud: fill => <path d="M17 54C9.5 54 5 49 5 42.5 5 36.5 9.5 32 15.5 31.5 16.5 21 24 14 33.5 14c8.5 0 15 6 16.5 14C56 29 60 34 60 40.5 60 48 55 54 47.5 54Z" fill={fill} />,
	ghost: fill => <path d="M11 32c0-13 9.5-22 21-22s21 9 21 22v24l-5.25-4-5.25 4-5.25-4L32 56l-5.25-4-5.25 4-5.25-4L11 56Z" fill={fill} />,
	bot: fill => <><path d="M32 15V7" stroke={fill} strokeWidth="3" strokeLinecap="round" /><circle cx="32" cy="6" r="3.5" fill={fill} /><rect x="9" y="15" width="46" height="40" rx="11" fill={fill} /></>,
	drop: fill => <path d="M32 6c11 14.5 21 24.5 21 35.5a21 21 0 0 1-42 0C11 30.5 21 20.5 32 6Z" fill={fill} />,
	cat: fill => <path d="M12 23 14 6.5l12 9.5c4-1.3 8-1.3 12 0l12-9.5L52 23c3.5 5.5 4 11.5 2.5 17C51 51 42.5 56 32 56s-19-5-22.5-16C8 34.5 8.5 28.5 12 23Z" fill={fill} />,
};
const eyeY = 32;
const eyesFor: Record<OrbitEyes, ReactNode> = {
	dots: <><circle cx="24.5" cy={eyeY} r="3.3" fill={ink} /><circle cx="39.5" cy={eyeY} r="3.3" fill={ink} /><circle cx="25.6" cy={eyeY - 1.1} r="1" fill="#fff" /><circle cx="40.6" cy={eyeY - 1.1} r="1" fill="#fff" /></>,
	diamonds: <><path d={`M24.5 ${eyeY - 4.5}l3.6 4.5-3.6 4.5-3.6-4.5Z`} fill={ink} /><path d={`M39.5 ${eyeY - 4.5}l3.6 4.5-3.6 4.5-3.6-4.5Z`} fill={ink} /></>,
	happy: <><path d={`M20.5 ${eyeY + 1.5}q4-5.5 8 0`} stroke={ink} strokeWidth="2.6" fill="none" strokeLinecap="round" /><path d={`M35.5 ${eyeY + 1.5}q4-5.5 8 0`} stroke={ink} strokeWidth="2.6" fill="none" strokeLinecap="round" /></>,
	wide: <><circle cx="24" cy={eyeY} r="5.6" fill="#fff" /><circle cx="40" cy={eyeY} r="5.6" fill="#fff" /><circle cx="25" cy={eyeY + 0.5} r="2.8" fill={ink} /><circle cx="41" cy={eyeY + 0.5} r="2.8" fill={ink} /></>,
	sleepy: <><path d={`M20.5 ${eyeY}q4 3.5 8 0`} stroke={ink} strokeWidth="2.6" fill="none" strokeLinecap="round" /><path d={`M35.5 ${eyeY}q4 3.5 8 0`} stroke={ink} strokeWidth="2.6" fill="none" strokeLinecap="round" /></>,
	visor: <><rect x="15" y={eyeY - 5} width="34" height="10" rx="5" fill={ink} /><circle cx="24" cy={eyeY} r="2.2" fill="#7ee0ff" /><circle cx="40" cy={eyeY} r="2.2" fill="#7ee0ff" /></>,
};
const closedEyes = <><path d={`M20.5 ${eyeY}q4 3.5 8 0`} stroke={ink} strokeWidth="2.6" fill="none" strokeLinecap="round" /><path d={`M35.5 ${eyeY}q4 3.5 8 0`} stroke={ink} strokeWidth="2.6" fill="none" strokeLinecap="round" /></>;
const crossedEyes = <g stroke={ink} strokeWidth="2.4" strokeLinecap="round"><path d={`M21.5 ${eyeY - 3}l6 6m0-6-6 6`} /><path d={`M36.5 ${eyeY - 3}l6 6m0-6-6 6`} /></g>;
const mouths: Record<OrbitMood, ReactNode> = {
	idle: <path d="M28 41.5q4 3.2 8 0" stroke={ink} strokeWidth="2.2" fill="none" strokeLinecap="round" />,
	working: <ellipse cx="32" cy="42" rx="2.4" ry="2.8" fill={ink} />,
	waiting: <path d="M29 42.5h6" stroke={ink} strokeWidth="2.2" strokeLinecap="round" />,
	paused: <path d="M30 42.5q2 1.2 4 0" stroke={ink} strokeWidth="2" fill="none" strokeLinecap="round" />,
	error: <path d="M27.5 43.5q2.25-2.5 4.5 0t4.5 0" stroke={ink} strokeWidth="2" fill="none" strokeLinecap="round" />,
};
const accessories: Record<OrbitAccessory, ReactNode> = {
	none: null,
	beret: <><path d="M15 15.5c3-8 31-9 34 0-3 3.5-31 3.5-34 0Z" fill="#2b2f45" /><circle cx="32" cy="8.6" r="1.8" fill="#2b2f45" /></>,
	glasses: <g stroke={ink} strokeWidth="1.8" fill="none"><circle cx="24.5" cy={eyeY} r="6.6" /><circle cx="39.5" cy={eyeY} r="6.6" /><path d={`M31.1 ${eyeY}h1.8M17.9 ${eyeY - 1}l-5-2M46.1 ${eyeY - 1}l5-2`} /></g>,
	bowtie: <><path d="M32 52.5l-8.5-5v10Zm0 0 8.5-5v10Z" fill="#e5484d" /><circle cx="32" cy="52.5" r="2.3" fill="#b8323a" /></>,
	headphones: <><path d="M10 33c0-15 9.5-25 22-25s22 10 22 25" stroke={ink} strokeWidth="3.4" fill="none" strokeLinecap="round" /><rect x="5.5" y="29" width="8" height="13" rx="3.5" fill={ink} /><rect x="50.5" y="29" width="8" height="13" rx="3.5" fill={ink} /></>,
	crown: <path d="M20 15.5 21.5 4l6 6 4.5-8 4.5 8 6-6 1.5 11.5Z" fill="#f5c542" stroke="#d9a400" strokeWidth="1" strokeLinejoin="round" />,
	partyhat: <><path d="M25 14 32-2l7 16Z" fill="#7c5cf2" /><path d="M27.6 8 36.4 8M26.3 11h11.4" stroke="#fff" strokeWidth="1.4" opacity=".8" /><circle cx="32" cy="-2" r="2.4" fill="#f5c542" /></>,
	sprout: <><path d="M32 11V3" stroke="#2fa86b" strokeWidth="2.2" strokeLinecap="round" /><path d="M32 6c-1-4-5-5.5-8.5-4.5 1 4 4.5 5.5 8.5 4.5Z" fill="#46c37b" /><path d="M32 4.5c1-3.5 4.5-5 8-4 -1 3.5-4.5 5-8 4Z" fill="#46c37b" /></>,
};

/**
 * `simple` is for small sizes (28 px and under: lists, reply headers): the body fills the tile and the eyes are larger, with
 * no blush, mouth or accessory, which at that size only blur into specks.
 */
function Character({ avatar, mood, simple }: { avatar: Extract<Avatar, { kind: "character" }>; mood: OrbitMood; simple?: boolean }) {
	const fill = orbitColors[avatar.color];
	const eyes = mood === "paused" ? closedEyes : mood === "error" ? crossedEyes : eyesFor[avatar.eyes];
	if (simple) return <svg viewBox="4 4 56 56" className="size-full">
		<g className="orbit-character">
			{bodies[avatar.body](fill)}
			{/* The scale sits on its own group: the blink animation sets a CSS transform on .orbit-eyes, which would replace it. */}
			<g transform={`translate(32 ${eyeY + 1}) scale(1.45) translate(-32 ${-eyeY})`}><g className="orbit-eyes">{eyes}</g></g>
		</g>
	</svg>;
	return <svg viewBox="-3 -6 70 70" className="size-[92%] overflow-visible">
		<g className="orbit-character">
			{bodies[avatar.body](fill)}
			<circle cx="18.5" cy="39" r="3.2" fill="#ff7aa8" opacity=".35" /><circle cx="45.5" cy="39" r="3.2" fill="#ff7aa8" opacity=".35" />
			<g className="orbit-eyes">{eyes}</g>
			{mouths[mood]}
			{accessories[avatar.accessory]}
		</g>
		{mood === "paused" && <text className="orbit-zz" x="50" y="12" fontSize="13" fontWeight="700" fill={ink} opacity=".7">z</text>}
		{mood === "waiting" && <g><circle cx="56" cy="8" r="7" fill="#f5a524" /><text x="56" y="12.2" fontSize="11" fontWeight="800" textAnchor="middle" fill="#fff">?</text></g>}
	</svg>;
}

/**
 * An Orbit's picture, like a contact's: a character, a simple shape or an uploaded image. Characters move with `mood`;
 * `motion` "status" moves them only while working or waiting (lists), "all" also floats and blinks when idle.
 */
export function OrbitAvatar({ avatar, mood = "idle", motion = "none", simple, className, title }: { avatar?: Avatar; mood?: OrbitMood; motion?: "none" | "status" | "all"; simple?: boolean; className?: string; title?: string }) {
	const value = avatar ?? defaultOrbitAvatar;
	const still = motion === "none" || (motion === "status" && mood !== "working" && mood !== "waiting");
	const label = { role: title ? "img" : undefined, "aria-label": title, "aria-hidden": title ? undefined : true, title } as const;
	if (value.kind === "image") return <span {...label} className={cn("block size-6 shrink-0 overflow-hidden rounded-md bg-muted", className)}><img alt="" src={value.image} className="size-full object-cover" /></span>;
	if (value.kind === "character") return <span {...label} style={{ backgroundColor: `color-mix(in srgb, ${orbitColors[value.color]} 16%, transparent)` }}
		className={cn("grid size-6 shrink-0 place-items-center overflow-hidden rounded-md", `orbit-mood-${mood}`, still && "orbit-still", className)}><Character avatar={value} mood={mood} simple={simple} /></span>;
	return <span {...label} style={{ backgroundColor: orbitColors[value.color] }} className={cn("grid size-6 shrink-0 place-items-center rounded-md text-white", className)}>
		<svg viewBox="0 0 24 24" className="size-[78%]">{shapes[value.shape]}</svg>
	</span>;
}

export const orbitShapeNames: Record<OrbitShape, string> = { orbit: "Orbit", circle: "Circle", square: "Square", diamond: "Diamond", hexagon: "Hexagon", triangle: "Triangle", star: "Star" };
export const orbitBodyNames: Record<OrbitBody, string> = { blob: "Blob", bean: "Bean", cloud: "Cloud", ghost: "Ghost", bot: "Bot", drop: "Drop", cat: "Cat" };
export const orbitEyeNames: Record<OrbitEyes, string> = { dots: "Dots", diamonds: "Diamonds", happy: "Happy", wide: "Wide", sleepy: "Sleepy", visor: "Visor" };
export const orbitAccessoryNames: Record<OrbitAccessory, string> = { none: "None", beret: "Beret", glasses: "Glasses", bowtie: "Bow tie", headphones: "Headphones", crown: "Crown", partyhat: "Party hat", sprout: "Sprout" };
