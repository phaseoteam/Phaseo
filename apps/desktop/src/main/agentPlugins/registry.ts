/**
 * The running app's plugin service, for code that builds skill catalogues and agent options without being handed it
 * (PhaseoSkills, the Claude and Codex adapters). Unset in tests and before main starts, which reads as no plugins.
 */
import type { AgentPluginService } from "./service";
import type { PluginSkillFile } from "./loader";

let current: Pick<AgentPluginService, "skillSources" | "claudePluginRoots"> | undefined;
export function setAgentPlugins(service: typeof current) { current = service; }

export type PluginSkillSource = { key: string; displayName: string; skills: PluginSkillFile[] };
export const pluginSkillSources = (): PluginSkillSource[] => current?.skillSources() ?? [];
export const claudePluginRoots = (): string[] => current?.claudePluginRoots() ?? [];
/** Folders holding enabled plugins' skill folders, for Codex's `skills/extraRoots/set`. */
export const pluginSkillRoots = (): string[] => [...new Set(pluginSkillSources().flatMap(source => source.skills.map(skill => skill.directory.replace(/[\\/][^\\/]+$/, ""))))];
