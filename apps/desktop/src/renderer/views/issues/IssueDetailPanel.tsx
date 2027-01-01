import { formatAgoShort } from "@phaseo/app-kit/format";
import { Callout } from "@phaseo/ui/callout";
import { useCallback, useEffect, useRef, useState } from "react";
import { ExternalLink, MessageSquare, MessageSquarePlus, RefreshCw, Send, X } from "lucide-react";
import { issueTrackerNames, type IssueDirectorySource, type TrackerIssue, type TrackerIssueDetails } from "../../../shared/issueTrackers";
import { errorText, useWorkspace } from "../../app/workspace";
import { MarkdownTextarea } from "../../components/MarkdownTextarea";
import { MessageContent } from "../../components/MessageContent";
import { Button } from "../../components/ui/button";
import { ScrollArea } from "../../components/ui/scroll-area";
import { showToast } from "../../components/ui/toast";
import { handNewChatDraft } from "../../lib/newChatDraft";
import { cn } from "../../lib/utils";
import { Tip } from "../pullRequests/presentation";
import { issueChatPrompt, issueLabel, linkedChats } from "./issueList.logic";
import { issueStatePresentation } from "./presentation";

const ago = (value: string) => { const short = formatAgoShort(value); return !short ? "" : short === "now" ? "just now" : `${short} ago`; };

/** Markdown from a tracker: on GitHub, `#123` and commit SHAs link into the repository. */
function IssueMarkdown({ text, issue }: { text: string; issue: Pick<TrackerIssue, "tracker" | "sourceId"> }) {
	return <div className="pr-comment-body min-w-0 text-xs"><MessageContent text={text} {...issue.tracker === "github" ? { repository: issue.sourceId.slice(7) } : {}} /></div>;
}

/**
 * One issue beside the list: its title, Markdown body and latest comments, a comment box, the chats linked to it, and
 * "Start a chat", which hands the issue to the new-chat composer and links it to the chat once it is sent.
 */
export function IssueDetailPanel({ entry, source, onClose }: { entry: TrackerIssue; source?: IssueDirectorySource; onClose: () => void }) {
	const { api, overview, select, setMode, setNewChatProjectId } = useWorkspace();
	const [details, setDetails] = useState<TrackerIssueDetails>();
	const [error, setError] = useState<string>(), [loading, setLoading] = useState(true);
	const [comment, setComment] = useState(""), [sending, setSending] = useState(false), [sendError, setSendError] = useState<string>();
	const generation = useRef(0);
	const load = useCallback(async () => {
		if (!api) return;
		const current = ++generation.current;
		setLoading(true); setError(undefined);
		try { const value = await api.trackerIssue({ sourceId: entry.sourceId, key: entry.key }); if (current === generation.current) setDetails(value); }
		catch (reason) { if (current === generation.current) setError(errorText(reason)); }
		finally { if (current === generation.current) setLoading(false); }
	}, [api, entry.sourceId, entry.key]);
	useEffect(() => { void load(); }, [load]);

	const issue = details ?? entry;
	const state = issueStatePresentation(issue.state);
	const chats = linkedChats(overview.tasks.filter(task => !task.archived), issue);
	const send = async () => {
		if (!api || sending || !comment.trim()) return;
		setSending(true); setSendError(undefined);
		try {
			const result = await api.commentOnTrackerIssue({ sourceId: entry.sourceId, key: entry.key }, comment);
			// Posted either way: the box clears so a failed refresh never invites the same comment twice.
			setComment("");
			if (result.issue) { setDetails(result.issue); showToast("success", "Comment posted"); }
			else showToast("success", "Comment posted", `It may not show until you refresh. ${result.refreshError ?? ""}`.trim());
		}
		catch (reason) { setSendError(errorText(reason)); }
		finally { setSending(false); }
	};
	const startChat = () => {
		const label = `${issueTrackerNames[issue.tracker]} ${issueLabel(issue)}`;
		handNewChatDraft(issueChatPrompt({ ...issue, body: details?.body ?? "" }), issue.tracker === "github" ? { label, reference: `${issue.sourceId.slice(7)}#${issue.key}` } : { label, url: issue.url });
		if (source?.projectId) setNewChatProjectId(source.projectId);
		setMode("code"); select(undefined);
	};
	const openInBrowser = () => { if (api) void api.openLink(issue.url).catch(reason => showToast("error", "Could not open the issue", errorText(reason))); };

	return <div className="flex min-h-0 min-w-0 flex-1 flex-col" aria-label={`Issue ${issueLabel(issue)}`}>
		<header className="flex h-10 min-h-10 shrink-0 items-center gap-2 border-b border-border/60 px-4">
			<span className="shrink-0 font-mono text-xs text-muted-foreground">{issueLabel(issue)}</span>
			<span className="min-w-0 truncate text-xs text-muted-foreground">{issue.tracker === "github" ? issue.project : `${issueTrackerNames[issue.tracker]} ${issue.sourceName}`}</span>
			<div className="min-w-0 flex-1" />
			<Tip label="Refresh"><Button size="icon-xs" variant="ghost" className="text-muted-foreground" aria-label="Refresh issue" disabled={loading} onClick={() => void load()}><RefreshCw className={cn("size-3.5", loading && "animate-spin")} /></Button></Tip>
			<Tip label="Open in browser"><Button size="icon-xs" variant="ghost" className="text-muted-foreground" aria-label="Open in browser" onClick={openInBrowser}><ExternalLink className="size-3.5" /></Button></Tip>
			<Tip label="Close"><Button size="icon-xs" variant="ghost" className="text-muted-foreground" aria-label="Close issue" onClick={onClose}><X className="size-3.5" /></Button></Tip>
		</header>
		<ScrollArea className="min-h-0 flex-1">
			<div className="mx-auto flex w-full max-w-3xl flex-col gap-5 px-5 pt-4 pb-8">
				<div className="space-y-2">
					<h2 className="text-base font-semibold [overflow-wrap:anywhere]">{issue.title}</h2>
					<div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
						<span className={cn("inline-flex items-center gap-1 font-medium", state.toneClassName)}><state.Icon aria-hidden className="size-3.5" />{issue.status || state.label}</span>
						{issue.author && <span>Opened by {issue.author} {ago(issue.createdAt)}</span>}
						{issue.tracker !== "github" && <span>{issue.project}</span>}
						{issue.assignees.length > 0 && <span>Assigned to {issue.assignees.join(", ")}</span>}
					</div>
					{issue.labels.length > 0 && <div className="flex flex-wrap gap-1">{issue.labels.map(label => <span key={label} className="rounded-[4px] bg-secondary px-1.5 py-0.5 text-[10px] font-medium text-secondary-foreground">{label}</span>)}</div>}
					<div className="flex flex-wrap gap-2 pt-1">
						<Button size="sm" onClick={startChat}><MessageSquarePlus className="size-3.5" />Start a chat from this issue</Button>
						<Button size="sm" variant="outline" onClick={openInBrowser}><ExternalLink className="size-3.5" />Open in browser</Button>
					</div>
				</div>
				{error && <Callout tone="critical" role="alert" title="Could not load this issue" action={<Button size="xs" variant="outline" onClick={() => void load()}>Retry</Button>}>{error}</Callout>}
				<section aria-label="Description" className="border-b border-border/60 pb-4">
					{!details && loading ? <p className="text-xs text-muted-foreground">Loading…</p> : details?.body.trim() ? <IssueMarkdown text={details.body} issue={issue} /> : details && <p className="text-xs text-muted-foreground">No description.</p>}
				</section>
				<section aria-label="Linked chats" className="space-y-1">
					<h3 className="text-xs font-medium text-muted-foreground">Linked chats</h3>
					{chats.length ? chats.map(task => <button key={task.id} type="button" onClick={() => select(task.id)} className="flex w-full min-w-0 items-center gap-2 rounded-md px-2 py-1.5 text-left text-xs hover:bg-accent/60">
						<MessageSquare aria-hidden className="size-3.5 shrink-0 text-muted-foreground" /><span className="min-w-0 flex-1 truncate">{task.title || "Untitled chat"}</span><span className="shrink-0 text-muted-foreground tabular-nums">{formatAgoShort(task.updatedAt)}</span>
					</button>) : <p className="px-2 text-xs text-muted-foreground">No chats are linked to this issue yet.</p>}
				</section>
				<section aria-label="Comments" className="space-y-3">
					<h3 className="text-xs font-medium text-muted-foreground">Comments{details ? ` ${details.commentCount}` : ""}</h3>
					{details && details.commentCount > details.comments.length && <p className="text-xs text-muted-foreground">Showing the latest {details.comments.length}. Open the issue in the browser for the rest.</p>}
					{details?.comments.map(item => <article key={item.id} className="space-y-1 border-b border-border/60 pb-3">
						<p className="text-xs"><span className="font-medium">{item.author ?? "Someone"}</span> <span className="text-muted-foreground">{ago(item.createdAt)}</span></p>
						<IssueMarkdown text={item.body} issue={issue} />
					</article>)}
					<div className="space-y-2" onKeyDown={event => { if (event.key === "Enter" && (event.metaKey || event.ctrlKey) && !event.nativeEvent.isComposing) { event.preventDefault(); void send(); } }}>
						<MarkdownTextarea ui value={comment} rows={4} disabled={sending || !details} placeholder="Add a comment" aria-label="Comment" className="min-h-20 text-xs" onChange={event => setComment(event.target.value)} />
						{sendError && <Callout tone="critical" role="alert">{sendError}</Callout>}
						<div className="flex justify-end"><Button size="xs" variant="outline" disabled={sending || !comment.trim() || !details} onClick={() => void send()}><Send className="size-3" />{sending ? "Posting…" : "Comment"}</Button></div>
					</div>
				</section>
			</div>
		</ScrollArea>
	</div>;
}
