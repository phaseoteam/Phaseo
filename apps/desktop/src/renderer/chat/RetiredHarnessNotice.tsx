import { useState } from "react";
import { TriangleAlert } from "lucide-react";
import type { Task } from "../../shared/workspace";
import { settingsProject } from "../../shared/projectSettings";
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
export function RetiredHarnessNotice({ task, onContinue, onOpenChat }: { task: Task; onContinue: (selection: ModelSelection) => Promise<void>; /** Where there is no model picker (a side chat): opens the chat full size, where there is one. */ onOpenChat?: () => void }) {
	const { overview, openSettings } = useWorkspace();
	const [busy, setBusy] = useState(false);
	if (!isRetiredChat(task) || task.archived) return null;
	// A project that turns Grok Build off is offered only the other agents, as in the model picker.
	const hidden = settingsProject(overview.projects, task.projectId)?.settings?.disabledHarnesses;
	const grokBuild = grokBuildContinuation(overview.accounts, Date.now(), hidden);
	const continueOn = async (selection: ModelSelection) => {
		setBusy(true);
		try { await onContinue(selection); } catch (reason) { showToast("error", "Could not continue the chat", errorText(reason)); } finally { setBusy(false); }
	};
	return <ComposerNotice variant="warning" role="status" label="Grok CLI retired" icon={<TriangleAlert />} title="Grok CLI is no longer supported" description="Continue this chat with Grok Build or another agent."
		actions={<>
			{grokBuild
				? <button type="button" disabled={busy} onClick={() => void continueOn(grokBuild)} className={action}>Continue on Grok Build</button>
				: !hidden?.includes("cursor") && <button type="button" onClick={() => openSettings("accounts")} className={action}>Set up Grok Build</button>}
			<button type="button" disabled={busy} onClick={() => onOpenChat ? onOpenChat() : window.dispatchEvent(new Event(openModelPickerEvent))} className={action}>Choose another agent</button>
		</>} />;
}
