import { defaultOrbitAvatar, orbitColors, type OrbitAvatar as Avatar, type OrbitShape } from "../../shared/orbits";
import { cn } from "../lib/utils";

/** Each shape, drawn white on the Orbit's colour in a 24-unit box. */
const shapes: Record<OrbitShape, React.ReactNode> = {
	orbit: <><circle cx="12" cy="12" r="2.6" fill="currentColor" /><ellipse cx="12" cy="12" rx="7.6" ry="3.4" transform="rotate(-30 12 12)" fill="none" stroke="currentColor" strokeWidth="1.8" /></>,
	circle: <circle cx="12" cy="12" r="6" fill="currentColor" />,
	square: <rect x="6.5" y="6.5" width="11" height="11" rx="2" fill="currentColor" />,
	diamond: <path d="M12 4.8 19.2 12 12 19.2 4.8 12Z" fill="currentColor" strokeLinejoin="round" />,
	hexagon: <path d="M12 4.6 18.4 8.3v7.4L12 19.4l-6.4-3.7V8.3Z" fill="currentColor" />,
	triangle: <path d="M12 5.6 19 18H5Z" fill="currentColor" strokeLinejoin="round" />,
	star: <polygon points="12,4.6 14.2,9.4 19.4,9.9 15.4,13.3 16.6,18.5 12,15.8 7.4,18.5 8.6,13.3 4.6,9.9 9.8,9.4" fill="currentColor" />,
};

/** An Orbit's picture: its shape on its colour, like a contact's. */
export function OrbitAvatar({ avatar, className, title }: { avatar?: Avatar; className?: string; title?: string }) {
	const value = avatar ?? defaultOrbitAvatar;
	return <span role={title ? "img" : undefined} aria-label={title} aria-hidden={title ? undefined : true} title={title}
		style={{ backgroundColor: orbitColors[value.color] }} className={cn("grid size-6 shrink-0 place-items-center rounded-md text-white", className)}>
		<svg viewBox="0 0 24 24" className="size-[78%]">{shapes[value.shape]}</svg>
	</span>;
}

export const orbitShapeNames: Record<OrbitShape, string> = { orbit: "Orbit", circle: "Circle", square: "Square", diamond: "Diamond", hexagon: "Hexagon", triangle: "Triangle", star: "Star" };
