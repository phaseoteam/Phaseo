import { DynamicIcon, iconNames, type IconName } from "lucide-react/dynamic";
import { defaultOrbitAvatar, orbitAvatarOf, orbitColors, type OrbitAvatar as Avatar } from "../../shared/orbits";
import { cn } from "../lib/utils";

/**
 * An Orbit's picture, like a contact's: a Lucide icon or an emoji on a tint of its colour. The icon scales with the tile, so
 * set the size with `className` (size-6 by default). An icon name Lucide doesn't have shows the default icon.
 */
export function OrbitAvatar({ avatar, className, title }: { avatar?: Avatar; className?: string; title?: string }) {
	const value = orbitAvatarOf(avatar ?? defaultOrbitAvatar), color = orbitColors[value.color];
	const label = { role: title ? "img" : undefined, "aria-label": title, "aria-hidden": title ? undefined : true, title } as const;
	const icon = value.kind === "icon" && (iconNames as string[]).includes(value.icon) ? value.icon : defaultOrbitAvatar.kind === "icon" ? defaultOrbitAvatar.icon : "orbit";
	return <span {...label} style={{ backgroundColor: `color-mix(in srgb, ${color} 15%, transparent)`, color }}
		className={cn("grid size-6 shrink-0 place-items-center overflow-hidden rounded-md [container-type:size]", className)}>
		{value.kind === "emoji"
			? <span className="text-[length:62cqh] leading-none">{value.emoji}</span>
			: <DynamicIcon name={icon as IconName} className="size-[62%]" strokeWidth={2.2} />}
	</span>;
}
