# Plugins

Settings ▸ Plugins installs plugins that add skills and MCP servers to every agent in Phaseo, whichever model a chat uses. The code is in `src/main/agentPlugins/`.

## Formats

Phaseo reads the open [Agent Plugins](https://agent-plugins.org) format (spec 1.0.0; 1.1.0 manifests load too, but their hooks don't run). A plugin is a folder with `plugin.json` at its root, skills in `skills/<name>/SKILL.md` and MCP servers in `mcp.json`.

It also reads plugins made for other apps, the way Codex does. When the root has no Agent Plugins manifest, it looks for `.codex-plugin/plugin.json`, then `.claude-plugin/plugin.json`, then `.cursor-plugin/plugin.json`. From those it takes the skills and the MCP servers (`.mcp.json` or `mcp.json`, or the paths the manifest names). Commands, agents, hooks and ChatGPT apps are listed under the plugin's Details as not run yet. A plugin with no skills or MCP servers is not installed.

Phaseo's own settings go under `extensions["app.phaseo"]` in `plugin.json`:

```json
{
  "extensions": {
    "app.phaseo": {
      "displayName": "Gmail",
      "mcp": {
        "gmail": { "signIn": "required", "oauth": { "client": "google", "scope": "https://www.googleapis.com/auth/gmail.readonly" } }
      }
    }
  }
}
```

- `signIn: "required"` is for servers that need a sign-in but never answer 401, such as Google's.
- `oauth.client` names one of Phaseo's registered OAuth clients.
- `oauth.scope` is the scope to sign in with.

Servers on `*mcp.googleapis.com` get these settings automatically, so Gmail plugins from other marketplaces work too.

## How plugins reach agents

- **MCP servers** are saved as MCP connections tagged with the plugin. They appear under MCP servers as "From a plugin", and sign-in, header storage and per-chat on and off work as for any server. Each connection's ID comes from the plugin and server name, so reinstalling keeps its sign-in.
  - Stdio servers start with `PLUGIN_ROOT` and `PLUGIN_DATA` set and placeholders expanded (spec §9).
  - Bare commands such as `npx` are resolved on PATH. On Windows, `.cmd` scripts start through `cmd.exe`.
- **Skills** go to each agent:
  - Phaseo chats get them as `plugin:<name>@<marketplace>/<skill>` (up to 128 KiB each).
  - Codex gets them through `skills/extraRoots/set`. This applies to its running process only and is never written to Codex's config.
  - Claude Code gets the plugin folder through its SDK's `plugins` option, with MCP discovery off. Plugins with hooks are left out for Claude, because Claude would run hooks Phaseo doesn't run for other agents.

## Where things live

Under the app's data folder:

- `plugins/state.json` records what is installed and on, and the marketplaces you added.
- `plugins/installed/<marketplace>/<name>/<version>/` holds a copy of each plugin. Plugins installed from a folder use `local`.
- `plugins/data/<marketplace>/<name>/` is `PLUGIN_DATA`, kept across updates.
- `plugins/marketplaces/<id>.json` is the last copy of each catalogue.

Bundled plugins ship in the app's `plugins/` folder, are keyed `<name>@phaseo`, start off, and can be turned off but not removed. They are:

- **Phaseo:** `mcp.phaseo.app`, plus the repository's `phaseo-*` skills, which `scripts/bundle-plugins.mjs` copies in at build time.
- **Gmail** and **Google Calendar:** Google's own Workspace MCP servers, plus a few skills.

## Marketplaces

Marketplaces are `marketplace.json` catalogues in GitHub repositories. Agent Plugins defines none, so this uses the format Codex, Claude Code and Cursor share. Built-in marketplaces are listed in this order:

1. Cursor (`cursor/plugins`), the most portable.
2. Codex (`openai/plugins`).
3. Claude (`anthropics/claude-plugins-official`).

You can add other repositories as `owner/repo`. Catalogues are fetched from raw.githubusercontent.com at most every six hours, or when you press Refresh.

Installing clones with Git: a shallow, partial, sparse clone of just the plugin's folder, pinned to `sha` or `ref` when the entry gives one. The following are listed but can't be installed:

- `npm`, `archive` and `command` sources;
- entries marked unavailable;
- entries Cursor's catalogue reserves for other clients.

## Google sign-in

Google's MCP servers have no dynamic client registration, so signing in needs an OAuth client registered in Google Cloud with the AI-agent setting on. Release builds set it with `PHASEO_GOOGLE_OAUTH_CLIENT_ID` (and `PHASEO_GOOGLE_OAUTH_CLIENT_SECRET` for a desktop client) at build time. Without one, enter your own client under the server's "Your own OAuth client" in MCP servers.
