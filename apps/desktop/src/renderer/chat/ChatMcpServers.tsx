import { useRef } from "react";
import { Plug, Settings2, TriangleAlert } from "lucide-react";
import { mcpInScope, mcpOnForChat, type McpConnection } from "../../shared/mcp";
import type { Task } from "../../shared/workspace";
import { DropdownMenu, DropdownMenuCheckboxItem, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger } from "../components/ui/dropdown-menu";
import { Tip } from "../components/ui/tooltip";
import { controlClass } from "./ComposerControls";

type ChatServers = Pick<Task, "projectId" | "mcpServers">;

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
const sameChoices = (left?: Record<string, boolean>, right?: Record<string, boolean>) => { const a = Object.entries(left ?? {}), b = right ?? {}; return a.length === Object.keys(b).length && a.every(([id, on]) => b[id] === on); };

/**
 * The message box's MCP servers menu: which of the saved servers (Settings' and the project's) this chat uses, starting
 * from Settings' defaults. The orchestration server is never listed; it is always on. Changes apply from the next turn.
 */
export function ChatMcpServers({ task, connections, onChange, onManage, disabled }: { task: ChatServers; connections: McpConnection[]; onChange: (choices: Record<string, boolean>) => void; onManage: () => void; disabled?: boolean }) {
	// The map last sent, until the chat comes back with it: a second quick toggle builds on the first, not on the older chat.
	const sent = useRef<Record<string, boolean>>(undefined);
	if (sent.current && sameChoices(sent.current, task.mcpServers)) sent.current = undefined;
	const chat: ChatServers = { projectId: task.projectId, mcpServers: sent.current ?? task.mcpServers };
	// Handlers read the map when they run, not as it was at the last render, so a toggle right after another keeps both.
	const latest = (): ChatServers => ({ projectId: task.projectId, mcpServers: sent.current ?? task.mcpServers });
	const change = (choices: Record<string, boolean>) => { sent.current = choices; onChange(choices); };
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
				onCheckedChange={value => change(nextMcpChoices(connection, value, latest()))}>
				<span className="flex min-w-0 flex-col">
					<span className="truncate text-[13px]">{connection.name}</span>
					{needsSignIn(connection) ? <span className="flex items-center gap-1 text-xs text-warning"><TriangleAlert aria-hidden className="size-3" />Sign in from Settings to use it</span>
						: chat.mcpServers?.[connection.id] !== undefined ? <span className="text-xs text-muted-foreground">{connection.enabled ? "Off for this chat" : "On for this chat"}</span> : null}
				</span>
			</DropdownMenuCheckboxItem>)}
			<DropdownMenuSeparator />
			{custom && <DropdownMenuItem onClick={() => change({})}>Use the defaults from Settings</DropdownMenuItem>}
			<DropdownMenuItem onClick={onManage}><Settings2 aria-hidden />Manage MCP servers</DropdownMenuItem>
		</DropdownMenuContent>
	</DropdownMenu>;
}
