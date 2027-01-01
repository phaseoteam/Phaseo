import { useEffect, useState } from "react";
import { FolderX } from "lucide-react";
import type { ProjectFolderState, Task } from "../../shared/workspace";
import { errorText, useWorkspace } from "../app/workspace";
import { showToast } from "../components/ui/toast";
import { openMoveChat } from "../shell/MoveChat";

/**
 * A chat whose project folder is gone from disk, or whose worktree was removed: says so, with Choose folder… (points the
 * project at its new location; not for worktrees) and Move to another project. Checked when the chat opens, after each
 * turn, when it fails and on Check again.
 */
export function MissingFolderNotice({ task }: { task: Task }) {
	const { api, overview, setOverview } = useWorkspace();
	const project = overview.projects.find(value => value.id === task.projectId);
	const [state, setState] = useState<ProjectFolderState>();
	const [check, setCheck] = useState(0);
	const [busy, setBusy] = useState(false);
	const projectId = project?.id, directory = project?.directory, removedAt = project?.worktree?.removedAt;
	const turnEnded = overview.tasks.find(value => value.id === task.id)?.lastCompletedAt;
	useEffect(() => {
		setState(undefined);
		if (!api || !projectId) return;
		let active = true;
		void api.projectFolderState(projectId).then(value => { if (active) setState(value); }, () => undefined);
		return () => { active = false; };
	}, [api, projectId, directory, removedAt, turnEnded, task.status, task.error, check]);
	if (!project || !state || state === "present") return null;
	const running = ["running", "waiting"].includes(task.status), movable = !task.delegation?.parentTaskId && !task.archived && !running;
	const relink = async () => {
		if (!api) return;
		setBusy(true);
		try { const next = await api.relinkProject(project.id); if (next) { setOverview(next); showToast("success", `${project.name} now uses the folder you chose`); } }
		catch (reason) { showToast("error", "Could not use that folder", errorText(reason)); }
		finally { setBusy(false); }
	};
	const button = (label: string, onClick: () => void) => <button type="button" disabled={busy} onClick={onClick} className="font-medium text-foreground hover:underline disabled:text-muted-foreground disabled:no-underline">{label}</button>;
	return <section role="alert" aria-label="Folder missing" className="flex flex-col gap-1 text-[13px] text-muted-foreground">
		<div className="flex items-start gap-1.5">
			<FolderX className="mt-0.5 size-4 shrink-0 text-warning" />
			<span className="min-w-0 text-foreground/85">{state === "removed"
				? `The worktree on ${project.worktree!.branch} was removed, so this chat has no folder to work in.`
				: <>The folder for {project.worktree ? `the worktree on ${project.worktree.branch}` : project.name} is missing: <span className="font-mono text-xs break-all">{project.directory}</span></>}</span>
		</div>
		<div className="ml-5.5 flex flex-wrap items-center gap-x-3 gap-y-1">
			{state === "missing" && !project.worktree && button("Choose folder…", () => void relink())}
			{movable && button("Move to another project", () => openMoveChat(task.id))}
			{button("Check again", () => setCheck(value => value + 1))}
		</div>
	</section>;
}
