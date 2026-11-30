// The animated persona and the lightweight orb shown while a realtime session runs.
import type { PersonaState } from "@/components/ai-elements/persona";
import { cn } from "@/lib/utils";
import dynamic from "@/lib/dynamic";

export const RealtimePersona = dynamic(
	() => import("@/components/ai-elements/persona").then((mod) => mod.Persona),
	{
		ssr: false,
		loading: () => <PersonaLoadingPlaceholder className="h-56 w-56" />,
	},
);

export function PersonaLoadingPlaceholder({ className }: { className?: string }) {

	return (
		<div
			className={cn(
				"relative flex shrink-0 items-center justify-center rounded-full",
				className,
			)}
			aria-hidden="true"
		>
			<div className="h-[62%] w-[62%] rounded-full border border-border/70 bg-muted/30 shadow-inner" />
			<div className="absolute h-[38%] w-[38%] rounded-full bg-background/80" />
		</div>
	);
}

export function LightweightRealtimeOrb({
	state,
	className,
}: {
	state: PersonaState;
	className?: string;
}) {

	const isActive = state !== "asleep" && state !== "idle";
	return (
		<div
			className={cn(
				"relative flex shrink-0 items-center justify-center rounded-full border border-border bg-background shadow-sm",
				className,
			)}
			aria-hidden="true"
			data-state={state}
		>
			<span
				className={cn(
					"absolute inset-[12%] rounded-full border transition-all duration-300",
					state === "listening" &&
						"border-sky-400/55 bg-sky-400/10 shadow-[0_0_42px_rgba(56,189,248,0.20)]",
					state === "thinking" &&
						"border-amber-400/55 bg-amber-400/10 shadow-[0_0_42px_rgba(251,191,36,0.18)]",
					state === "speaking" &&
						"border-emerald-400/55 bg-emerald-400/10 shadow-[0_0_42px_rgba(52,211,153,0.20)]",
					!isActive && "border-border bg-muted/30",
				)}
			/>
			<span
				className={cn(
					"absolute inset-[24%] rounded-full border border-border/70 bg-background transition-transform duration-300",
					state === "listening" && "scale-105",
					state === "thinking" && "scale-95",
					state === "speaking" && "scale-110",
				)}
			/>
			<span
				className={cn(
					"absolute h-[30%] w-[30%] rounded-full bg-foreground/80 transition-all duration-300",
					state === "asleep" && "scale-75 opacity-20",
					state === "idle" && "opacity-35",
					state === "listening" && "scale-90 bg-sky-500/80 opacity-80",
					state === "thinking" && "scale-75 bg-amber-500/80 opacity-75",
					state === "speaking" && "scale-125 bg-emerald-500/80 opacity-85",
				)}
			/>
			{isActive ? (
				<span className="absolute inset-[7%] rounded-full border border-foreground/10" />
			) : null}
		</div>
	);
}
