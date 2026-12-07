import { useState } from "react";
import { ShieldQuestion } from "lucide-react";
import { harnessNames } from "../../shared/harnessNames";
import { usageAccessReads, type UsageAccessProvider } from "../../shared/usageAccess";
import { errorText, useWorkspace } from "../app/workspace";
import { cn } from "../lib/utils";
import { answerUsageAccess } from "./usageAccess";
import type { UsageLocal } from "./usageLimitsStore";

/**
 * Where an agent's limits would show while Phaseo may not read them: what allowing reads, with Allow, and Don't allow
 * where the question is asked unprompted (the Usage page). Allowing checks `locals` of that agent at once.
 */
export function UsageAccessPrompt({ provider, locals, onAllowed, canDecline, className }: { provider: UsageAccessProvider; locals?: readonly UsageLocal[]; onAllowed?: () => void; canDecline?: boolean; className?: string }) {
	const { api } = useWorkspace();
	const [busy, setBusy] = useState(false), [error, setError] = useState("");
	const name = harnessNames[provider];
	const answer = async (value: "allowed" | "denied") => {
		if (!api) return;
		setBusy(true); setError("");
		try { await answerUsageAccess(api, provider, value, locals); if (value === "allowed") onAllowed?.(); }
		catch (reason) { setError(errorText(reason)); }
		finally { setBusy(false); }
	};
	const button = (label: string, value: "allowed" | "denied") => <button type="button" disabled={busy || !api} onClick={() => void answer(value)} className="font-medium text-foreground hover:underline disabled:text-muted-foreground disabled:no-underline">{label}</button>;
	return <section aria-label={`${name} usage access`} className={cn("flex items-start gap-2 text-xs", className)}>
		<ShieldQuestion className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
		<div className="flex min-w-0 flex-1 flex-col gap-1">
			<p className="font-semibold text-foreground">Allow Phaseo to read {name} usage?</p>
			<p className="text-muted-foreground">{usageAccessReads[provider]} You can change this in Settings, under Usage sources.</p>
			<div className="flex items-center gap-3 pt-0.5">{button("Allow", "allowed")}{canDecline && button("Don't allow", "denied")}</div>
			{error && <p role="alert" className="text-destructive">{error}</p>}
		</div>
	</section>;
}
