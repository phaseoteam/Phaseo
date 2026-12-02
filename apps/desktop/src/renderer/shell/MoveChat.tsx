import { useState, useSyncExternalStore, type ReactNode } from "react";
import { Check, FolderX } from "lucide-react";
import { harnessDisabled } from "../../shared/projectSettings";
import { harnessNames } from "../../shared/harnessNames";
import { errorText, useWorkspace } from "../app/workspace";
import { ProjectIcon } from "../components/ProjectIcon";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "../components/ui/dialog";
import { ScrollArea } from "../components/ui/scroll-area";
import { showToast } from "../components/ui/toast";
import { SettingsButton } from "../settings/SettingsLayout";
import { cn } from "../lib/utils";

let taskId: string | undefined;
const listeners = new Set<() => void>();
/** Opens Move to project for a chat, from its menus, the palette or the missing-folder notice. */
export function openMoveChat(id?: string) { taskId = id; for (const listener of listeners) listener(); }
const useTarget = () => useSyncExternalStore(listener => { listeners.add(listener); return () => { listeners.delete(listener); }; }, () => taskId);

/** Move to project: pick another project, or No project. The conversation moves; files stay where they are. */
export function MoveChatDialog() {
	const id = useTarget();
	const { overview, api, setOverview } = useWorkspace();
	const task = overview.tasks.find(value => value.id === id);
	const [selected, setSelected] = useState<string | null>();
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState("");
	const close = () => { if (busy) return; openMoveChat(undefined); setSelected(undefined); setError(""); };
	if (!task) return null;
	const current = overview.projects.find(project => project.id === task.projectId);
	const choices = overview.projects.filter(project => !project.worktree && !project.archived && project.id !== task.projectId);
	const running = ["running", "waiting"].includes(task.status);
	const move = async () => {
		if (!api || selected === undefined) return;
		setBusy(true); setError("");
		try {
			setOverview(await api.command({ type: "move-task-project", id: task.id, projectId: selected }));
			showToast("success", `Moved to ${selected ? overview.projects.find(project => project.id === selected)?.name ?? "the project" : "No project"}`);
			openMoveChat(undefined); setSelected(undefined);
		} catch (reason) { setError(errorText(reason)); } finally { setBusy(false); }
	};
	const row = (value: string | null, label: string, detail: string | undefined, icon: ReactNode, blocked?: string) => <button key={value ?? "none"} type="button" role="radio" aria-checked={selected === value} disabled={busy || Boolean(blocked)} title={blocked} onClick={() => setSelected(value)}
		className={cn("flex min-h-11 w-full min-w-0 items-center gap-2.5 rounded-md px-2.5 py-1.5 text-left text-[13px] hover:bg-muted/70 disabled:cursor-not-allowed disabled:opacity-50 disabled:hover:bg-transparent", selected === value && "bg-muted")}>
		{icon}
		<span className="flex min-w-0 flex-1 flex-col"><span className="truncate font-medium">{label}</span>{(blocked ?? detail) && <span className="truncate text-xs text-muted-foreground">{blocked ?? detail}</span>}</span>
		{selected === value && <Check className="size-4 shrink-0 text-primary" />}
	</button>;
	return <Dialog open onOpenChange={open => { if (!open) close(); }}>
		<DialogContent className="flex max-h-[min(600px,80vh)] flex-col gap-3 sm:max-w-md">
			<DialogHeader>
				<DialogTitle>Move to project</DialogTitle>
				<DialogDescription>
					The conversation moves with “{task.title}”. Files stay in their current folder, and the agent starts a new session in the new one with this conversation as context.
					{current?.worktree && !current.worktree.removedAt && ` The worktree on ${current.worktree.branch} stays on disk; this chat stops using it.`}
				</DialogDescription>
			</DialogHeader>
			<ScrollArea className="-mx-2 min-h-0 flex-1">
				<div role="radiogroup" aria-label="Destination project" className="flex flex-col divide-y divide-border px-2">
					{choices.map(project => row(project.id, project.name, project.directory, <ProjectIcon project={project} className="size-4 shrink-0" />, harnessDisabled(overview.projects, project.id, task.harness) ? `${harnessNames[task.harness]} is turned off for this project` : undefined))}
					{task.projectId && row(null, "No project", "A folder of its own, outside any project", <FolderX className="size-4 shrink-0 text-muted-foreground" />)}
				</div>
				{!choices.length && !task.projectId && <p className="px-4 py-6 text-center text-xs text-muted-foreground">Open a project folder first, then move this chat into it.</p>}
			</ScrollArea>
			{running && <p role="alert" className="text-xs text-muted-foreground">Stop this chat before moving it.</p>}
			{error && <p role="alert" className="text-xs text-destructive">{error}</p>}
			<DialogFooter>
				<SettingsButton variant="ghost" disabled={busy} onClick={close}>Cancel</SettingsButton>
				<SettingsButton variant="primary" disabled={busy || running || selected === undefined} onClick={() => void move()}>{busy ? "Moving…" : "Move chat"}</SettingsButton>
			</DialogFooter>
		</DialogContent>
	</Dialog>;
}
