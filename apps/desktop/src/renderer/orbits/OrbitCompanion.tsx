import { useEffect, useMemo, useRef, useState } from "react";
import { X } from "lucide-react";
import { openRequests, waitingRequests, type Orbit } from "../../shared/orbits";
import { useWorkspace } from "../app/workspace";
import { showToast } from "../components/ui/toast";
import { useNow } from "../lib/useNow";
import { cn } from "../lib/utils";
import { OrbitAvatar } from "./OrbitAvatar";
import { orbitMood, useCompanion, useOrbits } from "./orbitsData";

const size = 64, margin = 12;

/**
 * The companion: one Orbit's picture floating over the app, showing what it is doing in a speech bubble (working on what,
 * what it needs from you, paused). Click it to open the Orbit; drag it anywhere; tuck it away from its corner button, the
 * Orbit's menu or the command palette.
 */
export function OrbitCompanion() {
	const { overview, select, selectedId } = useWorkspace();
	const { orbits } = useOrbits();
	const [companion, setCompanion] = useCompanion();
	const now = useNow(15_000);
	const [drag, setDrag] = useState<{ x: number; y: number }>();
	const moved = useRef(false);
	const [viewport, setViewport] = useState(() => ({ width: window.innerWidth, height: window.innerHeight }));
	useEffect(() => { const resize = () => setViewport({ width: window.innerWidth, height: window.innerHeight }); window.addEventListener("resize", resize); return () => window.removeEventListener("resize", resize); }, []);
	const orbit = orbits.find(value => value.id === companion.orbitId && !value.archived) ?? (companion.orbitId ? undefined : orbits.find(value => value.primary && !value.archived));
	if (!companion.awake || !orbit) return null;
	const home = overview.tasks.find(task => task.id === orbit.homeTaskId);
	const mood = orbitMood(orbit, home, now);
	const clamp = (value: number, maximum: number) => Math.min(Math.max(margin, value), maximum - size - margin);
	const x = clamp(drag?.x ?? companion.x ?? viewport.width - size - 28, viewport.width), y = clamp(drag?.y ?? companion.y ?? viewport.height - size - 110, viewport.height);
	const bubble = speech(orbit, mood, home?.status, now);
	const left = x > viewport.width / 2;
	return <div className="group/companion fixed z-40 select-none" style={{ left: x, top: y, width: size }}>
		{bubble && <button type="button" onClick={() => select(orbit.homeTaskId)}
			className={cn("absolute bottom-[calc(100%+6px)] w-max max-w-60 rounded-lg border border-border bg-popover px-2.5 py-1.5 text-left text-xs leading-snug text-popover-foreground shadow-md transition-opacity",
				left ? "right-0" : "left-0", mood === "working" || mood === "waiting" ? "opacity-100" : "opacity-0 group-hover/companion:opacity-100")}>
			<span className="block font-semibold">{orbit.name}</span><span className="line-clamp-2 text-muted-foreground">{bubble}</span>
		</button>}
		<button type="button" aria-label={`${orbit.name}: ${bubble ?? "open"}`} title={orbit.homeTaskId === selectedId ? orbit.name : `Open ${orbit.name}`}
			onPointerDown={event => {
				if (event.button !== 0) return;
				const start = { x: event.clientX - x, y: event.clientY - y }, target = event.currentTarget;
				moved.current = false; target.setPointerCapture(event.pointerId);
				let last = { x, y };
				const move = (next: PointerEvent) => { last = { x: next.clientX - start.x, y: next.clientY - start.y }; if (Math.abs(last.x - x) + Math.abs(last.y - y) > 4) moved.current = true; setDrag(last); };
				const end = () => { target.removeEventListener("pointermove", move); target.removeEventListener("pointerup", end); target.removeEventListener("pointercancel", end); setDrag(undefined); if (moved.current) setCompanion({ ...companion, orbitId: orbit.id, x: clamp(last.x, window.innerWidth), y: clamp(last.y, window.innerHeight) }); };
				target.addEventListener("pointermove", move); target.addEventListener("pointerup", end); target.addEventListener("pointercancel", end);
			}}
			onClick={() => { if (!moved.current) select(orbit.homeTaskId); }}
			className={cn("block cursor-grab rounded-2xl outline-none focus-visible:ring-2 focus-visible:ring-ring/50 active:cursor-grabbing", drag && "cursor-grabbing")}>
			<OrbitAvatar avatar={orbit.avatar} className={cn("size-16 rounded-2xl bg-popover shadow-lg ring-1 ring-border/60", mood === "working" && "ring-2 ring-primary/50", mood === "waiting" && "ring-2 ring-warning/70")} />
		</button>
		<button type="button" aria-label="Tuck away companion" title="Tuck away" onClick={() => setCompanion({ ...companion, awake: false })}
			className="absolute -top-1.5 -right-1.5 grid size-5 place-items-center rounded-full border border-border bg-popover text-muted-foreground opacity-0 shadow-sm group-hover/companion:opacity-100 hover:text-foreground focus-visible:opacity-100"><X className="size-3" /></button>
	</div>;
}

function speech(orbit: Orbit, mood: ReturnType<typeof orbitMood>, status: string | undefined, now: number) {
	const asks = waitingRequests(orbit, now);
	if (mood === "paused") return "Paused";
	if (mood === "error") return status === "limited" ? "Hit a usage limit" : "Stopped. Open me to resume.";
	if (asks.length) return asks.length > 1 ? `${asks.length} things need you: ${asks[0].title}` : asks[0].title;
	if (mood === "waiting") return "Needs your input";
	const doing = orbit.plan.find(item => item.status === "doing");
	if (mood === "working") return doing ? `Working on ${doing.title}` : "Working";
	const done = orbit.plan.filter(item => item.status === "done").length;
	return orbit.goal ? (done ? `${done} done. All quiet.` : "All quiet.") : "Tell me my job.";
}

/** While Phaseo has focus, a new request from an Orbit shows as a toast (the background alert is main's, in index.ts). */
export function OrbitAlerts() {
	const { select, selectedId } = useWorkspace();
	const { orbits, loaded } = useOrbits();
	const seen = useRef<Set<string>>(undefined);
	const open = useMemo(() => orbits.filter(orbit => !orbit.archived && orbit.notify !== false).flatMap(orbit => openRequests(orbit).map(request => ({ orbit, request }))), [orbits]);
	useEffect(() => {
		if (!loaded) return;
		if (!seen.current) { seen.current = new Set(open.map(({ request }) => request.id)); return; }
		for (const { orbit, request } of open) {
			if (seen.current.has(request.id)) continue;
			seen.current.add(request.id);
			if (!document.hasFocus() || selectedId === orbit.homeTaskId) continue;
			showToast(request.kind === "fyi" ? "info" : "warning", `${orbit.name} ${request.kind === "fyi" ? "has an update" : "needs you"}`, request.title, { label: "Open", onClick: () => select(orbit.homeTaskId) });
		}
	}, [open, loaded, selectedId, select]);
	return null;
}
