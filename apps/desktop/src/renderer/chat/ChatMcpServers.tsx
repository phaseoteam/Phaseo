import { useRef, useState } from "react";
import { Plug, Settings2, TriangleAlert } from "lucide-react";
import { mcpInScope, mcpOnForChat, type McpConnection } from "../../shared/mcp";
import type { Task } from "../../shared/workspace";
import { DropdownMenu, DropdownMenuCheckboxItem, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger } from "../components/ui/dropdown-menu";
import { Tip } from "../components/ui/tooltip";
import { controlClass } from "./ComposerControls";

type ChatServers = Pick<Task, "projectId" | "mcpServers">;
type SavedChoices = Pick<Task, "revision" | "mcpServers">;
type Choices = Record<string, boolean>;

/**
 * A chat's choices after switching one server: a server back at Settings' default drops out, so it follows Settings again;
 * {} means the chat follows Settings for every server.
 */
export function nextMcpChoices(connection: McpConnection, on: boolean, task: ChatServers): Record<string, boolean> {
	const next = { ...task.mcpServers };
	if (on === connection.enabled) delete next[connection.id]; else next[connection.id] = on;
	return next;
}

const needsSignIn = (connection: McpConnection) => connection.transport === "http" && (connection.oauth?.status === "needs-sign-in" || connection.oauth?.status === "expired" || (Boolean(connection.oauth?.clientId) && !connection.oauth?.status));

/**
 * The message box's MCP servers menu: which of the saved servers (Settings' and the project's) this chat uses, starting
 * from Settings' defaults. The orchestration server is never listed; it is always on. Changes apply from the next turn.
 */
export function ChatMcpServers({ task, connections, onChange, onManage, disabled }: { task: ChatServers & SavedChoices; connections: McpConnection[]; onChange: (choices: Choices) => Promise<SavedChoices | undefined>; onManage: () => void; disabled?: boolean }) {
	const sent = useRef<Choices | undefined>(undefined);
	const [pending, setPending] = useState<Choices>();
	const [saved, setSaved] = useState<SavedChoices>();
	const persisted = saved && (saved.revision ?? 0) > (task.revision ?? 0) ? saved : task;
	const chat: ChatServers = { projectId: task.projectId, mcpServers: pending ?? persisted.mcpServers };
	const latest = (): ChatServers => ({ ...chat, mcpServers: sent.current ?? persisted.mcpServers });
	const change = async (choices: Choices) => {
		sent.current = choices;
		setPending(choices);
		try {
			const result = await onChange(choices);
			if (sent.current === choices && result) setSaved(result);
		} finally {
			if (sent.current === choices) { sent.current = undefined; setPending(undefined); }
		}
	};
	const servers = connections.filter(connection => mcpInScope(connection, task.projectId)).sort((left, right) => left.name.localeCompare(right.name));
	if (!servers.length) return null;
	const on = servers.filter(connection => mcpOnForChat(connection, chat)), custom = Object.keys(chat.mcpServers ?? {}).length > 0;
	const warning = on.some(needsSignIn);
	const label = `MCP servers: ${on.length} of ${servers.length} on${warning ? ", one needs sign-in" : ""}`;
	return <DropdownMenu>
		<Tip label={label}>
			<DropdownMenuTrigger disabled={disabled} render={<button type="button" aria-label={label} data-composer-mcp className={controlClass("sm", warning ? "text-warning hover:text-warning [&_svg]:text-current!" : undefined)} />}>
				{warning ? <TriangleAlert aria-hidden /> : <Plug aria-hidden />}<span data-composer-control-label>{on.length}</span>
			</DropdownMenuTrigger>
		</Tip>
		<DropdownMenuContent align="start" side="top" sideOffset={8} className="w-auto min-w-60 max-w-80 p-1">
			<DropdownMenuLabel className="px-2 py-1.5 text-xs font-medium text-muted-foreground">MCP servers for this chat</DropdownMenuLabel>
			{servers.map(connection => <DropdownMenuCheckboxItem key={connection.id} checked={mcpOnForChat(connection, chat)} closeOnClick={false}
				onCheckedChange={value => void change(nextMcpChoices(connection, value, latest()))}>
				<span className="flex min-w-0 flex-col">
					<span className="truncate text-[13px]">{connection.name}</span>
					{needsSignIn(connection) ? <span className="flex items-center gap-1 text-xs text-warning"><TriangleAlert aria-hidden className="size-3" />Sign in from Settings to use it</span>
						: chat.mcpServers?.[connection.id] !== undefined ? <span className="text-xs text-muted-foreground">{chat.mcpServers[connection.id] ? "On for this chat" : "Off for this chat"}</span> : null}
				</span>
			</DropdownMenuCheckboxItem>)}
			<DropdownMenuSeparator />
			{custom && <DropdownMenuItem onClick={() => void change({})}>Use the defaults from Settings</DropdownMenuItem>}
			<DropdownMenuItem onClick={onManage}><Settings2 aria-hidden />Manage MCP servers</DropdownMenuItem>
		</DropdownMenuContent>
	</DropdownMenu>;
}
