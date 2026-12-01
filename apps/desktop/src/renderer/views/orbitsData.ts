import { useCallback, useEffect, useState } from "react";
import type { Orbit, OrbitCommand } from "../../shared/orbits";
import { errorText } from "../app/workspace";

/** The Orbits, kept current. Its own module so the sidebar and a chat's Orbit panel can read them without loading the Orbits page. */
export function useOrbits() {
	const api = window.phaseoDesktop?.workspace;
	const [orbits, setOrbits] = useState<Orbit[]>([]);
	const [error, setError] = useState("");
	useEffect(() => {
		if (!api) return;
		let active = true;
		void api.orbits().then(values => { if (active) setOrbits(values); }, reason => { if (active) setError(errorText(reason)); });
		const unsubscribe = api.onOrbitsChange(setOrbits);
		return () => { active = false; unsubscribe(); };
	}, [api]);
	/** Runs an Orbit command; returns the home chat a new Orbit made, or undefined after showing the error. */
	const run = useCallback(async (command: OrbitCommand) => {
		if (!api) { setError("Open the desktop application to use Orbits."); return undefined; }
		setError("");
		try { const result = await api.orbit(command); setOrbits(result.orbits); return result; }
		catch (reason) { setError(errorText(reason)); return undefined; }
	}, [api]);
	return { orbits, error, setError, run };
}
