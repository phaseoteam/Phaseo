import { useCallback, useEffect, useState } from "react";
import { CircleQuestionMark, GitPullRequestArrow, Megaphone, ShieldAlert } from "lucide-react";
import type { Orbit, OrbitCommand, OrbitRequest } from "../../shared/orbits";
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
export function openNewOrbit(options: { primary?: boolean } = {}) { window.dispatchEvent(new CustomEvent(newOrbitEvent, { detail: options })); }
export function onNewOrbit(listener: (options: { primary?: boolean }) => void) {
	const handle = (event: Event) => listener((event as CustomEvent<{ primary?: boolean }>).detail ?? {});
	window.addEventListener(newOrbitEvent, handle);
	return () => window.removeEventListener(newOrbitEvent, handle);
}

/** Shows or hides an Orbit's details beside its chat (the title bar's name button). */
export const orbitDetailsKey = "phaseo.desktop.orbitDetailsOpen";

export const requestGlyphs: Record<OrbitRequest["kind"], Glyph & { label: string }> = {
	decision: { Icon: CircleQuestionMark, tone: "text-warning", label: "Decision" },
	review: { Icon: GitPullRequestArrow, tone: "text-warning", label: "Review" },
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
