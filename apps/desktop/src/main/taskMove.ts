import { randomUUID } from "node:crypto";
import type { Message, Project, Task } from "../shared/workspace";
import { harnessDisabled } from "../shared/projectSettings";

/** Removes the turn snapshots, which belong to the folder they were taken in; true when there were any. */
export function dropCheckpoints(task: Task) {
	if (!task.messages.some(message => message.checkpoint)) return false;
	task.messages = task.messages.map(message => { if (!message.checkpoint) return message; const { checkpoint: _, ...rest } = message; return rest; });
	return true;
}

/** Why a chat can't change project now, or undefined when it can. Its own turn, requests and setup all use the old folder. */
export function moveTaskBlocker(task: Task, running: boolean): string | undefined {
	if (task.archived) return "Restore this chat before moving it.";
	if (task.delegation?.parentTaskId) return "An agent's chat stays in the project of the chat that started it.";
	if (running || task.status === "running" || task.status === "waiting") return "Stop this chat before moving it to another project.";
	if (task.approvals?.length || task.questions?.length || task.forms?.length || task.secretRequests?.some(request => request.status === "pending")) return "Answer or dismiss this chat's pending requests before moving it.";
	if (task.steering?.some(message => message.status === "sending")) return "Wait for the instruction you sent to finish before moving this chat.";
	if (task.worktreeSetup && !task.worktreeSetup.finishedAt) return "Wait for this chat's worktree setup to finish before moving it.";
	return undefined;
}

/** Checks the destination: an available project other than the chat's own, whose settings allow the chat's agent; null is No project. */
export function moveTaskTarget(task: Task, projects: readonly Project[], projectId: string | null): Project | undefined {
	if ((task.projectId ?? null) === projectId) throw new Error(projectId ? "This chat is already in that project." : "This chat already has no project.");
	if (projectId === null) return undefined;
	const target = projects.find(project => project.id === projectId);
	if (!target || target.worktree?.removedAt) throw new Error("That project no longer exists.");
	if (target.archived) throw new Error("Unarchive that project before moving chats into it.");
	if (harnessDisabled(projects, projectId, task.harness)) throw new Error("This chat's agent is turned off for that project. Turn it back on in Project settings, or choose another project.");
	return target;
}

/**
 * Moves a stopped chat to `to` (undefined for No project) in place and returns the notice it adds to the timeline. The old
 * folder's state goes: its worktree setup, and turn snapshots, which Edit from here would otherwise restore into the new
 * folder. Folders are never touched; a worktree is only detached. Native sessions belong to their folder, so the next
 * turn starts a fresh session with the visible conversation as context, the way a handoff does (see handoffPrompt).
 * untrustedCheckout and forkCheckout stay: they only narrow what the agent loads, and nothing turns them off.
 */
export function applyTaskMove(task: Task, from: Project | undefined, to: Project | undefined, projectName: (project: Project) => string = project => project.name): Message {
	const now = new Date().toISOString();
	task.projectId = to?.id;
	task.nativeSessionId = undefined; task.nativeForkFrom = undefined;
	if (task.harness !== "phaseo") task.handoffFrom = task.harness;
	task.worktreeSetup = undefined; task.settleWhenTurnEnds = undefined; task.error = undefined;
	dropCheckpoints(task);
	const name = to ? projectName(to) : "No project";
	const left = from ? `${from.worktree ? `the worktree on ${from.worktree.branch}` : projectName(from)} (${from.directory})` : "its own folder";
	const detail = [
		`This chat moved from ${left} to ${to ? `${name} (${to.directory})` : "No project"}. Its files stayed where they were.`,
		...from?.worktree && !from.worktree.removedAt ? [`The worktree was detached from this chat, not deleted. It is still at ${from.directory} on branch ${from.worktree.branch}.`] : [],
		"The agent starts a new session in the new folder, with this conversation as context.",
	].join("\n");
	const notice: Message = { id: randomUUID(), role: "user", text: detail, notice: { kind: "moved", summary: `Moved to ${name}`, outcome: "updated" }, createdAt: now, startedAt: now, completedAt: now };
	task.messages.push(notice);
	return notice;
}
