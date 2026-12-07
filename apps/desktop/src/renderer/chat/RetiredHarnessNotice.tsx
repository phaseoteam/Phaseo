import { useState } from "react";
import { TriangleAlert } from "lucide-react";
import type { Task } from "../../shared/workspace";
import { errorText, useWorkspace } from "../app/workspace";
import { showToast } from "../components/ui/toast";
import type { ModelSelection } from "../lib/modelPreferences";
import { ComposerNotice } from "./ComposerBanner";
import { openModelPickerEvent } from "./composerActions";
import { grokBuildContinuation, isRetiredChat } from "./retiredHarness";

const action = "h-6 rounded-md px-1.5 text-xs font-medium text-foreground hover:bg-muted disabled:text-muted-foreground disabled:hover:bg-transparent";

/**
 * Above the composer of a Grok CLI chat: Grok CLI is retired, so the chat continues with Grok Build (or any other agent
 * from the model picker) through the same handoff as switching a chat's agent. The new chat carries the conversation.
 */
export function RetiredHarnessNotice({ task, onContinue }: { task: Task; onContinue: (selection: ModelSelection) => Promise<void> }) {
	const { overview, openSettings } = useWorkspace();
	const [busy, setBusy] = useState(false);
	if (!isRetiredChat(task) || task.archived) return null;
	const grokBuild = grokBuildContinuation(overview.accounts);
	const continueOn = async (selection: ModelSelection) => {
		setBusy(true);
		try { await onContinue(selection); } catch (reason) { showToast("error", "Could not continue the chat", errorText(reason)); } finally { setBusy(false); }
	};
	return <ComposerNotice variant="warning" role="status" label="Grok CLI retired" icon={<TriangleAlert />} title="Grok CLI is no longer supported" description="Continue this chat with Grok Build or another agent."
		actions={<>
			{grokBuild
				? <button type="button" disabled={busy} onClick={() => void continueOn(grokBuild)} className={action}>Continue on Grok Build</button>
				: <button type="button" onClick={() => openSettings("accounts")} className={action}>Set up Grok Build</button>}
			<button type="button" disabled={busy} onClick={() => window.dispatchEvent(new Event(openModelPickerEvent))} className={action}>Choose another agent</button>
		</>} />;
}
