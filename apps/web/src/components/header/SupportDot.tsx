import { getSupportAvailability } from "@/lib/support/schedule";
import { cn } from "@/lib/utils";

// Read the clock when the menu content mounts, even after a long idle session.
export function SupportDot({ variant }: { variant: "mobile" | "desktop" }) {
	const { isOpen } = getSupportAvailability();
	const mobile = variant === "mobile";
	const color = isOpen ? "bg-emerald-500" : "bg-amber-500";

	return (
		<span
			className={cn("relative flex h-2.5 w-2.5", mobile && "shrink-0")}
			aria-hidden="true"
		>
			{(mobile || isOpen) && (
				<span
					className={cn(
						"absolute inline-flex h-full w-full animate-ping rounded-full",
						mobile ? [color, "opacity-60"] : "bg-emerald-400 opacity-75",
					)}
				/>
			)}
			<span className={cn("relative inline-flex h-full w-full rounded-full", color)} />
		</span>
	);
}
