import { useEffect, useState } from "react";
import { Check, Orbit as OrbitIcon } from "lucide-react";
import { useWorkspace } from "../app/workspace";
import { Button } from "../components/ui/button";
import { cn } from "../lib/utils";
import { OrbitAvatar } from "./OrbitAvatar";
import { openNewOrbit, useOrbits } from "./orbitsData";

/**
 * Orbits with no Orbit open. With a primary Orbit, it opens that Orbit's chat, as the app's home. Without one it introduces
 * the primary Orbit: create one, or choose one of the person's Orbits.
 */
export function OrbitsHome() {
	const { select } = useWorkspace();
	const { orbits, loaded, error, run } = useOrbits();
	const active = orbits.filter(orbit => !orbit.archived);
	const primary = active.find(orbit => orbit.primary);
	const [choice, setChoice] = useState<string>();
	useEffect(() => { if (primary) select(primary.homeTaskId); }, [primary?.homeTaskId]);
	if (!loaded || primary) return null;
	return <div className="flex h-full items-center justify-center overflow-y-auto px-6 py-10">
		<div className="flex w-full max-w-md flex-col gap-5">
			<div className="flex flex-col gap-3">
				<span className="grid size-11 place-items-center rounded-lg bg-primary/10 text-primary"><OrbitIcon className="size-6" /></span>
				<h1 className="text-xl font-semibold">Introducing your primary Orbit</h1>
				<p className="text-[13px] leading-relaxed text-muted-foreground">Orbits are teammates that own a job for days or weeks: following a topic, looking after an inbox, a weekly report, a codebase. They plan the work, use your connected apps, start agents in parallel, remember how you like things done and come back to you only when they need you.</p>
				<p className="text-[13px] leading-relaxed text-muted-foreground">Your primary Orbit is the one you talk to first. It checks in with you, keeps an eye on your other Orbits and hands them work. Each Orbit runs on the model you choose: one of your subscriptions or your Phaseo API key.</p>
			</div>
			{active.length > 0 && <div role="radiogroup" aria-label="Choose an existing Orbit" className="flex flex-col gap-0.5">
				<p className="pb-1 text-xs font-medium text-muted-foreground">Choose an existing Orbit</p>
				{active.map(orbit => <button key={orbit.id} type="button" role="radio" aria-checked={choice === orbit.id} onClick={() => setChoice(orbit.id)}
					className={cn("flex h-10 items-center gap-2.5 rounded-md px-2 text-left text-[13px] hover:bg-muted", choice === orbit.id && "bg-muted")}>
					<OrbitAvatar avatar={orbit.avatar} simple />
					<span className="min-w-0 flex-1 truncate">{orbit.name}</span>
					{choice === orbit.id && <Check className="size-4 text-primary" />}
				</button>)}
			</div>}
			{error && <p role="alert" className="text-xs text-destructive">{error}</p>}
			<div className="flex flex-wrap items-center gap-2">
				{active.length > 0 && <Button size="sm" disabled={!choice} onClick={() => { if (choice) void run({ type: "make-primary", id: choice }); }}>Confirm</Button>}
				<Button size="sm" variant={active.length ? "outline" : "default"} onClick={() => openNewOrbit({ primary: true })}>Create primary Orbit</Button>
			</div>
		</div>
	</div>;
}
