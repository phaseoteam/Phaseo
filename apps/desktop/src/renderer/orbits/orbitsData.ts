import { useCallback, useEffect, useState, useSyncExternalStore } from "react";
import { CircleQuestionMark, Eye, Megaphone, ShieldAlert } from "lucide-react";
import { waitingRequests, type Orbit, type OrbitCommand, type OrbitRequest } from "../../shared/orbits";
import type { TaskOverview } from "../../shared/workspaceOverview";
import { errorText } from "../app/workspace";
import type { Glyph } from "../views/Inbox";

/** The Orbits, kept current. Its own module so the sidebar, the title bar and an Orbit's chat read them without loading more. */
export function useOrbits() {
	const api = window.phaseoDesktop?.workspace;
	const [orbits, setOrbits] = useState<Orbit[]>([]);
	const [loaded, setLoaded] = useState(!api);
	const [error, setError] = useState("");
	useEffect(() => {
		if (!api) return;
		let active = true;
		void api.orbits().then(values => { if (active) { setOrbits(values); setLoaded(true); } }, reason => { if (active) { setError(errorText(reason)); setLoaded(true); } });
		const unsubscribe = api.onOrbitsChange(values => { setOrbits(values); setLoaded(true); });
		return () => { active = false; unsubscribe(); };
	}, [api]);
	/** Runs an Orbit command; returns the home chat a new Orbit made, or undefined after showing the error. */
	const run = useCallback(async (command: OrbitCommand) => {
		if (!api) { setError("Open the desktop application to use Orbits."); return undefined; }
		setError("");
		try { const result = await api.orbit(command); setOrbits(result.orbits); return result; }
		catch (reason) { setError(errorText(reason)); return undefined; }
	}, [api]);
	return { orbits, loaded, error, setError, run };
}

/** Opens the New Orbit dialog (mounted once in App.tsx), as the primary Orbit when asked. */
const newOrbitEvent = "phaseo:new-orbit";
let pendingNewOrbit: { primary?: boolean } | undefined;
export function openNewOrbit(options: { primary?: boolean } = {}) { pendingNewOrbit = options; window.dispatchEvent(new CustomEvent(newOrbitEvent, { detail: options })); }
export function onNewOrbit(listener: (options: { primary?: boolean }) => void) {
	const handle = (event: Event) => { pendingNewOrbit = undefined; listener((event as CustomEvent<{ primary?: boolean }>).detail ?? {}); };
	window.addEventListener(newOrbitEvent, handle);
	// The dialog loads lazily; an open asked for before it mounted is delivered now.
	if (pendingNewOrbit) { const options = pendingNewOrbit; pendingNewOrbit = undefined; listener(options); }
	return () => window.removeEventListener(newOrbitEvent, handle);
}


export const requestGlyphs: Record<OrbitRequest["kind"], Glyph & { label: string }> = {
	decision: { Icon: CircleQuestionMark, tone: "text-warning", label: "Decision" },
	review: { Icon: Eye, tone: "text-warning", label: "Review" },
	permission: { Icon: ShieldAlert, tone: "text-warning", label: "Permission" },
	fyi: { Icon: Megaphone, label: "For your information" },
};

/** What an Orbit is doing, from its home chat. */
export function orbitStatus(orbit: Orbit, home: TaskOverview | undefined) {
	if (orbit.archived) return "Archived";
	if (orbit.paused) return "Paused";
	if (!home) return "Chat missing";
	if (home.status === "running") return "Working";
	if (home.status === "waiting" || home.approvalsCount || home.answersCount) return "Needs your input";
	if (home.status === "failed") return "Stopped with an error";
	if (home.status === "limited") return "Usage limit reached";
	if (home.status === "interrupted") return "Stopped";
	return "Idle";
}
export function planProgress(orbit: Orbit) {
	const counted = orbit.plan.filter(item => item.status !== "dropped");
	return counted.length ? `${counted.filter(item => item.status === "done").length} of ${counted.length} done` : "No plan yet";
}

/** How an Orbit's character looks right now (OrbitAvatar's mood). */
/** What an Orbit is doing, for the companion's speech bubble. */
export type OrbitMood = "idle" | "working" | "waiting" | "paused" | "error";
export function orbitMood(orbit: Orbit, home: TaskOverview | undefined, now = Date.now()): OrbitMood {
	if (orbit.paused || orbit.archived) return "paused";
	if (home && (home.status === "failed" || home.status === "interrupted" || home.status === "limited")) return "error";
	if (waitingRequests(orbit, now).length || home?.approvalsCount || home?.answersCount || home?.status === "waiting") return "waiting";
	if (home?.status === "running") return "working";
	return "idle";
}

/** A remembered setting that every component using it sees change at once (usePersistedState keeps a copy per component). */
const settingListeners = new Map<string, Set<() => void>>();
const settingCache = new Map<string, unknown>();
function readSetting<T>(key: string, initial: T): T {
	if (settingCache.has(key)) return settingCache.get(key) as T;
	let value = initial;
	try { const stored = window.localStorage.getItem(key); if (stored) value = JSON.parse(stored) as T; } catch { /* Storage unavailable: use the default. */ }
	settingCache.set(key, value);
	return value;
}
export function useSharedSetting<T>(key: string, initial: T) {
	const value = useSyncExternalStore(listener => {
		const listeners = settingListeners.get(key) ?? new Set(); listeners.add(listener); settingListeners.set(key, listeners);
		return () => { listeners.delete(listener); };
	}, () => readSetting(key, initial));
	const set = useCallback((next: T) => {
		settingCache.set(key, next);
		try { window.localStorage.setItem(key, JSON.stringify(next)); } catch { /* Kept for this session. */ }
		for (const listener of settingListeners.get(key) ?? []) listener();
	}, [key]);
	return [value, set] as const;
}

/** Whether an Orbit's details show beside its chat. */
export const useOrbitDetailsOpen = () => useSharedSetting("phaseo.desktop.orbitDetailsOpen", true);
/** The floating companion: which Orbit, whether it is awake, and where it was left. */
export type CompanionState = { awake: boolean; orbitId?: string; x?: number; y?: number };
const companionInitial: CompanionState = { awake: false };
export const useCompanion = () => useSharedSetting<CompanionState>("phaseo.desktop.orbitCompanion", companionInitial);

/**
 * One shared copy of the Orbits for places drawn many times, such as every reply's header in an Orbit's chat: one request
 * and one subscription however many read it.
 */
let sharedOrbits: Orbit[] | undefined;
const sharedListeners = new Set<() => void>();
let sharedStarted = false;
function subscribeShared(listener: () => void) {
	sharedListeners.add(listener);
	const api = window.phaseoDesktop?.workspace;
	if (!sharedStarted && api) {
		sharedStarted = true;
		const set = (values: Orbit[]) => { sharedOrbits = values; for (const notify of sharedListeners) notify(); };
		void api.orbits().then(set, () => undefined);
		api.onOrbitsChange(set);
	}
	return () => { sharedListeners.delete(listener); };
}
/** The Orbit with this id, once the Orbits have loaded. */
export function useOrbitById(id: string | undefined) {
	const orbits = useSyncExternalStore(subscribeShared, () => sharedOrbits);
	return id ? orbits?.find(orbit => orbit.id === id) : undefined;
}
