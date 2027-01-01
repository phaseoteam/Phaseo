import type { Task } from "../../shared/workspace";
import { SecretRequestNotice } from "./SecretRequestNotice";
import { UsageLimitNotice } from "./UsageLimitNotice";
import { WorktreeSetupNotice } from "./WorktreeSetupNotice";
import { BranchChangedNotice } from "./BranchChangedNotice";
import { MissingFolderNotice } from "./MissingFolderNotice";

/** Notices at the end of a chat that come from the app rather than the agent: a missing folder, worktree setup, a changed branch, secret requests and usage limits. */
export function ChatNotices({ task }: { task: Task }) {
	return <>
		<MissingFolderNotice task={task} />
		<WorktreeSetupNotice task={task} />
		<BranchChangedNotice task={task} />
		<SecretRequestNotice task={task} />
		<UsageLimitNotice task={task} />
	</>;
}
