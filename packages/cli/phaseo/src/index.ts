#!/usr/bin/env node
import { createHash, randomBytes } from "node:crypto";
import { spawn } from "node:child_process";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { clearScreenDown, cursorTo, moveCursor } from "node:readline";
import { createInterface } from "node:readline/promises";
import { stdin as input, stdout as output } from "node:process";
import {
	apiFetch,
	assertApiRootAllowed,
	authorizeUrl,
	exchangeAuthorizationCode,
	getSessionAccessToken,
	isCustomApiRoot,
	isTrustedBrowserUrl,
	normalizeApiRoot,
	oauthUrl,
	parseScopeArgument,
	pollDeviceToken,
	revokeRefreshToken,
	startDeviceLogin,
} from "./api.js";
import { PHASEO_MCP_URL, createMcpTokenSource, exchangeCliTokenForMcp, mcpEndpoint, mcpScopes, runMcpBridge } from "./mcp.js";
import { clearSession, readSession, writeSession } from "./session.js";
import { openUrl, prefersDeviceCodeByEnvironment } from "./browser.js";
import { printError, printJson, renderTable, sanitizeTerminalText, terminalUi, type TableColumn, type TerminalOptions } from "./output.js";
import { filterPricingRoutes, renderPricingDetails, renderPricingTable } from "./pricing.js";
import { keysPageUrl, modelPageUrl, providerPageUrl, requestPageUrl } from "./links.js";
import { CLI_VERSION } from "./generated/meta.js";
import { createDoctorReport, detectInstalledPackageManager, type DoctorReport, type PackageManager } from "./installation.js";
import { getVersionInfo, removeCommandFor, updateCommandFor, updateInvocationFor } from "./release.js";
import { runCurie } from "./curie.js";
import { appendQuery, compact, flagBool, flagNumber, flagString, parseCsvFlag, parseJsonFlag, resolveWorkspaceFlag } from "./flags.js";
import { managementHelpEntries, runManagementCommand } from "./management.js";
import { parityHelpEntries, parseIpAllowlist, runParityCommand } from "./parity.js";
import { integrationCredentialsForNewLogin, revokeIntegrationGatewayCredential } from "./integrations/credential.js";
import { findPackageManagerExecutable, packageManagerChildEnv, packageManagerChildInvocation, windowsCommandInterpreter } from "./integrations/installer.js";

export { prefersDeviceCodeByEnvironment, windowsBrowserOpenArgs } from "./browser.js";

type ParsedArgs = {
	command: string[];
	flags: Record<string, string | boolean>;
	passthrough?: string[];
};

type HttpMethod = "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
type LoginMethod = "browser" | "device";
type CallbackOutcome =
	| { ok: true; code: string; state: string }
	| { ok: false; error: string; errorDescription?: string; state?: string };

type CallbackInspection =
	| CallbackOutcome
	| { ok: false; pending: true };

type HelpEntry = {
	usage: string[];
	description?: string;
};

type LoginMethodOption = {
	value: LoginMethod;
	label: string;
	description: string;
};

const LOGIN_METHOD_OPTIONS: LoginMethodOption[] = [
	{
		value: "browser",
		label: "Sign in with Phaseo",
		description: "Open a browser, approve access, and return here automatically.",
	},
	{
		value: "device",
		label: "Sign in with Device Code",
		description: "Best for SSH, remote shells, and terminals without browser callback support.",
	},
];

export function parseArgs(argv: string[]): ParsedArgs {
	const command: string[] = [];
	const flags: Record<string, string | boolean> = {};
	let passthrough: string[] | undefined;
	for (let i = 0; i < argv.length; i++) {
		const arg = argv[i];
		if (arg === "--") {
			passthrough = argv.slice(i + 1);
			break;
		}
		if (arg === "-h") {
			flags.help = true;
			continue;
		}
		if (arg === "-v" || arg === "-V") {
			flags.version = true;
			continue;
		}
		if (arg.startsWith("--")) {
			const [rawKey, inlineValue] = arg.slice(2).split("=", 2);
			if (inlineValue !== undefined) {
				flags[rawKey] = inlineValue;
				continue;
			}
			const next = argv[i + 1];
			if (next && !next.startsWith("-")) {
				flags[rawKey] = next;
				i += 1;
			} else {
				flags[rawKey] = true;
			}
			continue;
		}
		command.push(arg);
	}
	return passthrough ? { command, flags, passthrough } : { command, flags };
}

function sleep(ms: number) {
	return new Promise((resolve) => setTimeout(resolve, ms));
}

function base64Url(input: Buffer): string {
	return input.toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

function randomBase64Url(byteLength: number): string {
	return base64Url(randomBytes(byteLength));
}

function sha256Base64Url(value: string): string {
	return base64Url(createHash("sha256").update(value).digest());
}

function formatMoneyFromNanos(nanos: unknown): string {
	const value = Number(nanos ?? 0);
	if (!Number.isFinite(value)) return "$0.000000";
	return `$${(value / 1_000_000_000).toFixed(6)}`;
}

const HELP_ENTRIES: Record<string, HelpEntry> = {
	root: {
		description: "Phaseo CLI",
		usage: [
			"phaseo login [--api-url <url> [--allow-custom-api-url]] [--method browser|device] [--browser] [--device-code] [--scopes <csv>] [--json]",
			"phaseo <codex|claude-code|hermes|opencode|fx|pi|prime-agent|deepseek-harness|openclaw|aider|roo-code|kilo-code|continue|cursor|zed> [--model <id>] [--catalog all|default] [--key <key>|--key-stdin] [--dry-run] [--json]",
			"phaseo <cline|kilo|omp|muse|minimax> [--model <id>] [--catalog all|default] [--key <key>|--key-stdin] [--dry-run] [--skip-install] -- [harness args]",
			"phaseo logout [--json]",
			"phaseo whoami [--json]",
			"phaseo version | v [--json]",
			"phaseo update [--check] [--json]",
			"phaseo doctor [--json]",
			"phaseo mcp [--manage]",
			"",
			"phaseo keys --help",
			"phaseo workspaces --help",
			"phaseo presets --help",
			"phaseo settings --help",
			"phaseo guardrails --help",
			"phaseo oauth-clients --help",
			"phaseo management-keys --help",
			"phaseo models --help",
			"phaseo providers --help",
			"phaseo organisations --help",
			"phaseo endpoints --help",
			"phaseo pricing --help",
			"phaseo credits --help",
			"phaseo activity --help",
			"phaseo logs --help",
			"phaseo analytics --help",
			"phaseo generation --help",
			"phaseo curie --help",
			"phaseo integrations --help",
			"phaseo webhooks --help",
			"phaseo byok --help",
			"phaseo budgets --help",
			"phaseo department-budgets --help",
			"phaseo spend-rules --help",
			"phaseo spend-blocks --help",
			"phaseo rate-limits --help",
			"phaseo observability --help",
			"phaseo notifications --help",
			"phaseo routing --help",
			"phaseo private-models --help",
			"phaseo classifiers --help",
			"phaseo data-contribution --help",
			"phaseo identity --help",
			"phaseo workload-identity --help",
			"phaseo audit-events --help",
			"phaseo apps --help",
			"phaseo feedback --help",
			"phaseo preset-test-runs --help",
			"phaseo events --help",
			"phaseo invites --help",
			"phaseo authorized-apps --help",
			"phaseo profile --help",
			"phaseo api --help",
			"",
			"Login scopes:",
			"  Default login requests full first-party CLI access across the control plane.",
			"  Use --scopes workspaces:read,keys:write,... when a narrower token is preferred.",
			"  Use --scopes billing:write to also allow credit top-ups (phaseo credits add).",
			"  feedback, events and preset-test-runs need feedback:read,feedback:write, which are not requested by default.",
			"  byok and private-models work with the default scopes; sessions from before they were allowed need phaseo login again.",
			"",
			"Confirmation:",
			"  Commands that show [--yes] ask before they delete, revoke, lift, rotate, or merge. Agents and scripts pass --yes.",
			"",
			"Environment:",
			"  PHASEO_API_URL  Override API root, defaults to https://api.phaseo.app",
			"  PHASEO_WEB_URL  Web app that table links open, defaults to https://phaseo.app",
			"  NO_HYPERLINKS   Print plain text instead of clickable links; FORCE_HYPERLINK=1 turns links on",
			"  PHASEO_ALLOW_CUSTOM_API_URL=1  Allow login to an API root other than api.phaseo.app or loopback (same as --allow-custom-api-url)",
		],
	},
	setup: {
		description: "Configure an installed coding harness with a dedicated Phaseo key and compatible model catalog. The first setup opens a dashboard page where you approve the key (name, spending limit and expiry); the CLI then picks it up once. --key uses a key you made in the dashboard instead.",
		usage: ["phaseo setup <integration> [--model <id>] [--catalog all|default] [--key <key>|--key-stdin] [--dry-run] [--json]"],
	},
	run: {
		description: "Launch Cline, Kilo Code, oh-my-pi, Muse Code, or MiniMax Code against the Phaseo gateway without changing persistent harness configuration.",
		usage: ["phaseo run <cline|kilo|omp|muse|minimax> [--model <id>] [--catalog all|default] [--key <key>|--key-stdin] [--dry-run] [--skip-install] -- [harness args]"],
	},
	login: {
		usage: [
			"phaseo login [--api-url <url> [--allow-custom-api-url]] [--method browser|device] [--browser] [--device-code] [--scopes <csv>] [--json]",
		],
	},
	version: {
		usage: ["phaseo version [--json]", "phaseo v [--json]"],
		description: "Show the installed version and compare it with the latest published release.",
	},
	update: {
		usage: ["phaseo update [--check] [--json]"],
		description: "Update the active Phaseo installation with its package manager.",
	},
	doctor: {
		usage: ["phaseo doctor [--json]"],
		description: "Inspect the active installation and find shadowed Phaseo commands on PATH.",
	},
	curie: {
		usage: [
			"phaseo curie run <config.json> [--repeats <n>] [--report <path>] [--base-url <url> --allow-custom-base-url --api-key-env PHASEO_CURIE_API_KEY] [--dry-run] [--json]",
		],
		description: "Run a local model comparison from a JSON configuration.",
	},
	"curie run": { usage: ["phaseo curie run <config.json> [--repeats <n>] [--report <path>] [--base-url <url> --allow-custom-base-url --api-key-env PHASEO_CURIE_API_KEY] [--dry-run] [--json]"] },
	integrations: {
		description: "Configure coding agents to use the Phaseo gateway with a dedicated key per integration. Codex, Claude Code, Pi, Prime Agent and OpenClaw fetch it on demand through phaseo integrations credential; Aider, Continue, Hermes, OpenCode and DeepSeek Harness store it in their own config or credential files. You approve each new key in the browser, where the dashboard shows its name, $100 monthly spend limit and 90-day expiry; setup asks for a new one when a key expires. --key uses a key you made in the dashboard instead. To rotate a key, run phaseo integrations remove <integration>, then phaseo setup <integration>.",
		usage: [
			"phaseo integrations list [integration] [--json]",
			"phaseo integrations status [integration] [--json]",
			"phaseo integrations credential <integration>",
			"phaseo integrations remove <integration> [--dry-run] [--json]",
		],
	},
	"integrations list": { usage: ["phaseo integrations list [integration] [--json]"] },
	"integrations status": { usage: ["phaseo integrations status [integration] [--json]"] },
	"integrations setup": { usage: ["phaseo integrations setup <integration> [--model <id>] [--catalog all|default] [--key <key>|--key-stdin] [--dry-run] [--json]"] },
	"integrations remove": { usage: ["phaseo integrations remove <integration> [--dry-run] [--json]"] },
	mcp: {
		description: "Run the Phaseo MCP over stdio for a local agent, signed in with your phaseo login (no second sign-in). Read-only unless you pass --manage, which adds the account management tools your login allows; your agent must still confirm each change with you. It never runs paid model calls. Add it with: claude mcp add phaseo -- phaseo mcp, or codex mcp add phaseo -- phaseo mcp. Each MCP token lasts 15 minutes; after phaseo logout it stops when the current one runs out.",
		usage: ["phaseo mcp [--manage]"],
	},
	logout: { usage: ["phaseo logout [--json]"] },
	whoami: { usage: ["phaseo whoami [--json]"] },
	keys: {
		description: "Manage API keys. They belong to the workspace you chose at phaseo login unless you pass --workspace <id-or-slug>, which names another workspace where you are an owner or admin (phaseo whoami lists yours). --workspace needs a phaseo login session; API keys and management keys can only manage their own workspace.",
		usage: [
			"phaseo keys current [--json]",
			"phaseo keys list [--workspace <id-or-slug>] [--limit <n>] [--offset <n>] [--include-disabled] [--json]",
			"phaseo keys create --name <name> [--workspace <id-or-slug>] [--limit <usd>] [--limit-reset daily|weekly|monthly] [--expires-at <iso>] [--show-secret] [--json]",
			"phaseo keys get <id-or-hash> [--workspace <id-or-slug>] [--json]",
			"phaseo keys update <id-or-hash> [--workspace <id-or-slug>] [--name <name>] [--disabled true|false] [--limit <usd>] [--limit-reset daily|weekly|monthly] [--ip-allowlist <label=address,...>|none] [--json]",
			"phaseo keys delete <id-or-hash> [--workspace <id-or-slug>] [--json]",
		],
	},
	"keys current": { usage: ["phaseo keys current [--json]"] },
	"keys list": { usage: ["phaseo keys list [--workspace <id-or-slug>] [--limit <n>] [--offset <n>] [--include-disabled] [--json]"] },
	"keys create": { usage: ["phaseo keys create --name <name> [--workspace <id-or-slug>] [--limit <usd>] [--limit-reset daily|weekly|monthly] [--expires-at <iso>] [--show-secret] [--json]"] },
	"keys get": { usage: ["phaseo keys get <id-or-hash> [--workspace <id-or-slug>] [--json]"] },
	"keys update": { usage: ["phaseo keys update <id-or-hash> [--workspace <id-or-slug>] [--name <name>] [--disabled true|false] [--limit <usd>] [--limit-reset daily|weekly|monthly] [--ip-allowlist <label=address,...>|none] [--json]"] },
	"keys delete": { usage: ["phaseo keys delete <id-or-hash> [--workspace <id-or-slug>] [--json]"] },
	workspaces: {
		usage: [
			"phaseo workspaces list [--json]",
			"phaseo workspaces create --name <name> [--slug <slug>] [--json]",
			"phaseo workspaces get <id-or-slug> [--json]",
			"phaseo workspaces update <id-or-slug> [--name <name>] [--slug <slug>] [--json]",
			"phaseo workspaces delete <id-or-slug> [--json]",
			"phaseo workspaces members <id-or-slug> [--json]",
			"phaseo workspaces add-members <id-or-slug> --user-ids <id,id> [--role member|admin] [--json]",
			"phaseo workspaces remove-members <id-or-slug> --user-ids <id,id> [--json]",
		],
	},
	"workspaces list": { usage: ["phaseo workspaces list [--json]"] },
	"workspaces create": { usage: ["phaseo workspaces create --name <name> [--slug <slug>] [--json]"] },
	"workspaces get": { usage: ["phaseo workspaces get <id-or-slug> [--json]"] },
	"workspaces update": { usage: ["phaseo workspaces update <id-or-slug> [--name <name>] [--slug <slug>] [--json]"] },
	"workspaces delete": { usage: ["phaseo workspaces delete <id-or-slug> [--json]"] },
	"workspaces members": { usage: ["phaseo workspaces members <id-or-slug> [--json]"] },
	"workspaces add-members": { usage: ["phaseo workspaces add-members <id-or-slug> --user-ids <id,id> [--role member|admin] [--json]"] },
	"workspaces remove-members": { usage: ["phaseo workspaces remove-members <id-or-slug> --user-ids <id,id> [--json]"] },
	presets: {
		usage: [
			"phaseo presets list [--json]",
			"phaseo presets create --name <@name> [--model <model>] [--system-prompt <text>] [--config-json <json>] [--json]",
			"phaseo presets get <id-or-slug-or-name> [--json]",
			"phaseo presets update <id-or-slug-or-name> [--config-json <json>] [--json]",
			"phaseo presets delete <id-or-slug-or-name> [--json]",
		],
	},
	"presets list": { usage: ["phaseo presets list [--json]"] },
	"presets create": { usage: ["phaseo presets create --name <@name> [--model <model>] [--system-prompt <text>] [--config-json <json>] [--json]"] },
	"presets get": { usage: ["phaseo presets get <id-or-slug-or-name> [--json]"] },
	"presets update": { usage: ["phaseo presets update <id-or-slug-or-name> [--config-json <json>] [--json]"] },
	"presets delete": { usage: ["phaseo presets delete <id-or-slug-or-name> [--json]"] },
	settings: {
		usage: [
			"phaseo settings get [--json]",
			"phaseo settings update [--routing-mode balanced|price|latency|throughput] [--body-json <json>] [--json]",
		],
	},
	"settings get": { usage: ["phaseo settings get [--json]"] },
	"settings update": { usage: ["phaseo settings update [--routing-mode balanced|price|latency|throughput] [--body-json <json>] [--json]"] },
	guardrails: {
		usage: [
			"phaseo guardrails list [--json]",
			"phaseo guardrails create --name <name> [--body-json <json>] [--json]",
			"phaseo guardrails get <id> [--json]",
			"phaseo guardrails update <id> --body-json <json> [--json]",
			"phaseo guardrails delete <id> [--json]",
			"phaseo guardrails list-keys <id> [--json]",
			"phaseo guardrails add-keys <id> --key-ids <id,id> [--json]",
			"phaseo guardrails remove-keys <id> --key-ids <id,id> [--json]",
			"phaseo guardrails list-members <id> [--json]",
			"phaseo guardrails add-members <id> --user-ids <id,id> [--json]",
			"phaseo guardrails remove-members <id> --user-ids <id,id> [--json]",
			"phaseo guardrails set-keys <id> --key-ids <id,id> [--json]",
		],
	},
	"guardrails list": { usage: ["phaseo guardrails list [--json]"] },
	"guardrails create": { usage: ["phaseo guardrails create --name <name> [--body-json <json>] [--json]"] },
	"guardrails get": { usage: ["phaseo guardrails get <id> [--json]"] },
	"guardrails update": { usage: ["phaseo guardrails update <id> --body-json <json> [--json]"] },
	"guardrails delete": { usage: ["phaseo guardrails delete <id> [--json]"] },
	"guardrails list-keys": { usage: ["phaseo guardrails list-keys <id> [--json]"] },
	"guardrails add-keys": { usage: ["phaseo guardrails add-keys <id> --key-ids <id,id> [--json]"] },
	"guardrails remove-keys": { usage: ["phaseo guardrails remove-keys <id> --key-ids <id,id> [--json]"] },
	"guardrails list-members": { usage: ["phaseo guardrails list-members <id> [--json]"] },
	"guardrails add-members": { usage: ["phaseo guardrails add-members <id> --user-ids <id,id> [--json]"] },
	"guardrails remove-members": { usage: ["phaseo guardrails remove-members <id> --user-ids <id,id> [--json]"] },
	"guardrails set-keys": { usage: ["phaseo guardrails set-keys <id> --key-ids <id,id> [--json]"] },
	"oauth-clients": {
		usage: [
			"phaseo oauth-clients list [--json]",
			"phaseo oauth-clients create --name <name> --redirect-uri <uri>|--redirect-uris <uri,uri> [--client-type public|confidential] [--scopes scope_a,scope_b] [--show-secret] [--json]",
			"phaseo oauth-clients get <client-id> [--json]",
			"phaseo oauth-clients update <client-id> [--name <name>] [--redirect-uri <uri>|--redirect-uris <uri,uri>] [--scopes scope_a,scope_b] [--json]",
			"phaseo oauth-clients delete <client-id> [--json]",
			"phaseo oauth-clients regenerate-secret <client-id> [--show-secret] [--json]",
		],
	},
	"oauth-clients list": { usage: ["phaseo oauth-clients list [--json]"] },
	"oauth-clients create": { usage: ["phaseo oauth-clients create --name <name> --redirect-uri <uri>|--redirect-uris <uri,uri> [--client-type public|confidential] [--scopes scope_a,scope_b] [--show-secret] [--json]"] },
	"oauth-clients get": { usage: ["phaseo oauth-clients get <client-id> [--json]"] },
	"oauth-clients update": { usage: ["phaseo oauth-clients update <client-id> [--name <name>] [--redirect-uri <uri>|--redirect-uris <uri,uri>] [--scopes scope_a,scope_b] [--json]"] },
	"oauth-clients delete": { usage: ["phaseo oauth-clients delete <client-id> [--json]"] },
	"oauth-clients regenerate-secret": { usage: ["phaseo oauth-clients regenerate-secret <client-id> [--show-secret] [--json]"] },
	"management-keys": {
		usage: [
			"phaseo management-keys list [--json]",
			"phaseo management-keys create --name <name> [--template raycast-readonly|read-only|read-write|full-control] [--scopes scope_a,scope_b] [--show-secret] [--json]",
			"phaseo management-keys get <id> [--json]",
			"phaseo management-keys update <id> [--name <name>] [--paused true|false] [--json]",
			"phaseo management-keys delete <id> [--json]",
		],
	},
	"management-keys list": { usage: ["phaseo management-keys list [--json]"] },
	"management-keys create": { usage: ["phaseo management-keys create --name <name> [--show-secret] [--json]"] },
	"management-keys get": { usage: ["phaseo management-keys get <id> [--json]"] },
	"management-keys update": { usage: ["phaseo management-keys update <id> [--name <name>] [--template raycast-readonly|read-only|read-write|full-control] [--paused true|false] [--json]"] },
	"management-keys delete": { usage: ["phaseo management-keys delete <id> [--json]"] },
	models: { usage: [
		"phaseo models list [--limit <n>] [--offset <n>] [--all] [--json]",
		"phaseo models get <model-id> [--json]",
	] },
	"models list": { usage: ["phaseo models list [--limit <n>] [--offset <n>] [--all] [--json]"] },
	"models get": { usage: ["phaseo models get <model-id> [--json]"] },
	providers: { usage: ["phaseo providers list [--json]"] },
	"providers list": { usage: ["phaseo providers list [--json]"] },
	organisations: { usage: ["phaseo organisations list [--limit <n>] [--offset <n>] [--json]"] },
	"organisations list": { usage: ["phaseo organisations list [--limit <n>] [--offset <n>] [--json]"] },
	endpoints: { usage: ["phaseo endpoints list [--json]"] },
	"endpoints list": { usage: ["phaseo endpoints list [--json]"] },
	pricing: {
		usage: [
			"phaseo pricing models [--model <text>] [--provider <id>] [--endpoint <id>] [--tier <tier>] [--limit <n>] [--details] [--json]",
			"phaseo pricing get <model> [--provider <id>] [--endpoint <id>] [--tier <tier>] [--json]",
			"phaseo pricing calculate --provider <provider> --model <model> --endpoint <endpoint> --usage-json <json>",
		],
	},
	"pricing models": { usage: ["phaseo pricing models [--model <text>] [--provider <id>] [--endpoint <id>] [--tier <tier>] [--limit <n>] [--details] [--json]"] },
	"pricing get": { usage: ["phaseo pricing get <model> [--provider <id>] [--endpoint <id>] [--tier <tier>] [--json]"] },
	"pricing calculate": { usage: ["phaseo pricing calculate --provider <provider> --model <model> --endpoint <endpoint> --usage-json <json>"] },
	credits: {
		usage: [
			"phaseo credits get [--json]",
			"phaseo credits add --amount <usd> [--workspace <id>] [--idempotency-key <key>] [--open] [--no-wait] [--json]",
			"phaseo credits topups get <id> [--json]",
			"",
			"Top-ups:",
			"  Needs the opt-in billing:write scope: phaseo login --scopes billing:write",
			"  $5 to $500 per top-up. With a saved card, workspace owners and admins get an email and one of them",
			"  confirms the charge; otherwise the command prints a checkout link for a person to pay with a new card.",
			"  Declined, expired and failed top-ups end with a reason code; do not retry them automatically.",
		],
	},
	"credits get": { usage: ["phaseo credits get [--json]"] },
	"credits add": {
		description: "Add credits. Nothing is charged until a workspace owner or admin confirms by email, or pays at the printed checkout link.",
		usage: ["phaseo credits add --amount <usd> [--workspace <id>] [--idempotency-key <key>] [--open] [--no-wait] [--json]"],
	},
	"credits topups": { usage: ["phaseo credits topups get <id> [--json]"] },
	activity: { usage: ["phaseo activity list [--days <n>] [--limit <n>] [--offset <n>] [--json]"] },
	"activity list": { usage: ["phaseo activity list [--days <n>] [--limit <n>] [--offset <n>] [--json]"] },
	logs: {
		usage: [
			"phaseo logs list [--since <15m|1h|7d>] [--from <iso>] [--to <iso>] [--status <success|error|2xx|4xx|5xx|code>] [--provider <id>] [--model <id>] [--endpoint <path>] [--request-id <id>] [--key-id <id>] [--session-id <id>] [--error-code <code>] [--workspace <id>] [--limit <n>] [--offset <n>] [--json]",
			"phaseo logs get <request-id> [--workspace <id>] [--json]",
		],
	},
	"logs list": { usage: ["phaseo logs list [--since <15m|1h|7d>] [--from <iso>] [--to <iso>] [--status <success|error|2xx|4xx|5xx|code>] [--provider <id>] [--model <id>] [--endpoint <path>] [--request-id <id>] [--key-id <id>] [--session-id <id>] [--error-code <code>] [--workspace <id>] [--limit <n>] [--offset <n>] [--json]"] },
	"logs get": { usage: ["phaseo logs get <request-id> [--workspace <id>] [--json]"] },
	analytics: { usage: ["phaseo analytics get [--date YYYY-MM-DD] [--limit <n>] [--offset <n>] [--json]"] },
	"analytics get": { usage: ["phaseo analytics get [--date YYYY-MM-DD] [--limit <n>] [--offset <n>] [--json]"] },
	generation: { usage: ["phaseo generation get --id <request-id> [--json]"] },
	"generation get": { usage: ["phaseo generation get --id <request-id> [--json]"] },
	webhooks: {
		usage: [
			"phaseo webhooks list [--limit <n>] [--offset <n>] [--include-deleted] [--json]",
			"phaseo webhooks create --url <https-url> [--name <name>] [--events <event,event>] [--show-secret] [--json]",
			"phaseo webhooks get <id> [--json]",
			"phaseo webhooks update <id> [--url <https-url>] [--name <name>] [--events <event,event>] [--status active|disabled] [--json]",
			"phaseo webhooks rotate-secret <id> [--show-secret] [--json]",
			"phaseo webhooks delete <id> [--json]",
		],
	},
	"webhooks list": { usage: ["phaseo webhooks list [--limit <n>] [--offset <n>] [--include-deleted] [--json]"] },
	"webhooks create": { usage: ["phaseo webhooks create --url <https-url> [--name <name>] [--events <event,event>] [--show-secret] [--json]"] },
	"webhooks get": { usage: ["phaseo webhooks get <id> [--json]"] },
	"webhooks update": { usage: ["phaseo webhooks update <id> [--url <https-url>] [--name <name>] [--events <event,event>] [--status active|disabled] [--json]"] },
	"webhooks rotate-secret": { usage: ["phaseo webhooks rotate-secret <id> [--show-secret] [--json]"] },
	"webhooks delete": { usage: ["phaseo webhooks delete <id> [--json]"] },
	api: {
		description: "Send an authenticated request when no dedicated Phaseo command is available.",
		usage: [
			"phaseo api get <v1-path> [--json]",
			"phaseo api post <v1-path> --body-json <json> [--json]",
			"phaseo api put <v1-path> --body-json <json> [--json]",
			"phaseo api patch <v1-path> --body-json <json> [--json]",
			"phaseo api delete <v1-path> [--json]",
		],
	},
	"api get": { usage: ["phaseo api get <v1-path> [--json]"] },
	"api post": { usage: ["phaseo api post <v1-path> --body-json <json> [--json]"] },
	"api put": { usage: ["phaseo api put <v1-path> --body-json <json> [--json]"] },
	"api patch": { usage: ["phaseo api patch <v1-path> --body-json <json> [--json]"] },
	"api delete": { usage: ["phaseo api delete <v1-path> [--json]"] },
};

const DATA_CONTRIBUTION_USAGE: Record<string, string> = {
	"data-contribution get": "phaseo data-contribution get [--json]",
	"data-contribution enable": "phaseo data-contribution enable [--reason <text>] [--json]",
	"data-contribution disable": "phaseo data-contribution disable [--reason <text>] [--json]",
	"data-contribution classifiers create": "phaseo data-contribution classifiers create --name <name> [--body-json <json>] [--json]",
	"data-contribution classifiers update": "phaseo data-contribution classifiers update <id> --body-json <json> [--json]",
	"data-contribution classifiers delete": "phaseo data-contribution classifiers delete <id> [--json]",
};

for (const [key, usage] of Object.entries(DATA_CONTRIBUTION_USAGE)) {
	HELP_ENTRIES[key] = { usage: [usage] };
	const words = key.split(" ");
	for (let length = 1; length < words.length; length++) {
		const prefix = words.slice(0, length).join(" ");
		HELP_ENTRIES[prefix] ??= { usage: [] };
		HELP_ENTRIES[prefix].usage.push(usage);
	}
}

for (const [key, entry] of [...Object.entries(managementHelpEntries()), ...Object.entries(parityHelpEntries())]) {
	const existing = HELP_ENTRIES[key];
	if (!existing) {
		HELP_ENTRIES[key] = entry;
		continue;
	}
	for (const line of entry.usage) if (!existing.usage.includes(line)) existing.usage.push(line);
	if (!existing.description && entry.description) existing.description = entry.description;
}

export function helpKeyForCommand(command: string[]): string {
	if (command[0]?.toLowerCase() === "v") return "version";
	for (let length = Math.min(command.length, 4); length >= 1; length--) {
		const key = command.slice(0, length).join(" ");
		if (key in HELP_ENTRIES) return key;
	}
	return "root";
}

export function renderHelp(command: string[], terminalOptions: TerminalOptions = {}): string {
	const key = helpKeyForCommand(command);
	const entry = HELP_ENTRIES[key] ?? HELP_ENTRIES.root;
	const ui = terminalUi(terminalOptions);
	const lines: string[] = [];
	if (key === "root") {
		lines.push(ui.brand(entry.description ?? "Phaseo CLI"), ui.dim("One gateway. Every model."), "", ui.heading("Usage"));
	} else {
		lines.push(`${ui.brand("Phaseo CLI")} ${ui.dim("·")} ${ui.accent(key)}`);
		if (entry.description) lines.push("", entry.description);
		lines.push("", ui.heading("Usage"));
	}
	for (const usageLine of entry.usage) {
		if (usageLine === "") {
			lines.push("");
			continue;
		}
		if (usageLine.endsWith(":")) {
			lines.push(usageLine);
			continue;
		}
		lines.push(`  ${usageLine}`);
	}
	return `${lines.join("\n")}\n`;
}

function printHelp(command: string[] = []) {
	process.stdout.write(renderHelp(command));
}

export function renderVersionText(details: {
	version: string;
	packageManager: string;
	installCommand: string;
	updateCommand: string;
	latestVersion: string | null;
	updateAvailable: boolean;
}): string {
	const lines = [
		`Phaseo CLI ${details.version}`,
		`Package manager: ${details.packageManager}`,
		`Install: ${details.installCommand}`,
		`Update: ${details.updateCommand}`,
	];
	if (details.latestVersion) {
		lines.push(
			details.updateAvailable
				? `Latest: ${details.latestVersion} (update available)`
				: `Latest: ${details.latestVersion}`,
		);
	}
	return `${lines.join("\n")}\n`;
}

async function printVersion(flags: Record<string, string | boolean>) {
	const refreshVersion = flagBool(flags, "refresh-version") || flagBool(flags, "check-update");
	const info = await getVersionInfo({
		lookupLatest: true,
		forceLatestLookup: refreshVersion,
	});
	if (flagBool(flags, "json")) {
		printJson(info);
		return;
	}
	process.stdout.write(renderVersionText(info));
}

export function renderDoctorText(report: DoctorReport): string {
	const manager = report.installation.manager ?? "unknown";
	const lines = [
		`Phaseo CLI ${report.version}`,
		`Package manager: ${manager}`,
		`Current executable: ${report.installation.currentExecutable}`,
		`Active PATH command: ${report.path.active ?? "not found"}`,
	];
	if (report.installation.updateCommand) lines.push(`Update: ${report.installation.updateCommand}`);
	if (report.issues.length === 0) {
		lines.push("Status: healthy");
	} else {
		for (const issue of report.issues) {
			lines.push("", `Warning: ${issue.summary}`);
			for (const command of issue.remediation) lines.push(`  ${command}`);
		}
	}
	return `${lines.join("\n")}\n`;
}

async function doctor(flags: Record<string, string | boolean>) {
	const report = createDoctorReport({
		version: CLI_VERSION,
		updateCommandFor,
		removeCommandFor,
	});
	if (flagBool(flags, "json")) return printJson(report);
	process.stdout.write(renderDoctorText(report));
}

/** Resolves the package manager to an absolute path and runs it without a shell. */
export async function updateChildInvocation(
	manager: PackageManager,
	env: NodeJS.ProcessEnv = process.env,
	platform: NodeJS.Platform = process.platform,
	commandInterpreter = windowsCommandInterpreter(env),
) {
	const executable = await findPackageManagerExecutable(manager, env, platform);
	if (!executable) throw new Error(`Could not find ${manager} on PATH. Run: ${updateCommandFor(manager)}`);
	const invocation = updateInvocationFor(manager, platform);
	return packageManagerChildInvocation({ command: manager, executable, args: invocation.args }, platform, commandInterpreter);
}

async function updateCli(flags: Record<string, string | boolean>) {
	if (flagBool(flags, "check")) {
		await printVersion({ ...flags, "refresh-version": true });
		return;
	}
	const manager = detectInstalledPackageManager();
	if (!manager) {
		throw new Error("Could not determine how this Phaseo CLI was installed. Run `phaseo doctor` for installation details.");
	}
	const childInvocation = await updateChildInvocation(manager);
	const json = flagBool(flags, "json");
	if (!json) process.stdout.write(`Updating with ${updateCommandFor(manager)}\n`);
	await new Promise<void>((resolve, reject) => {
		const child = spawn(childInvocation.command, childInvocation.args, {
			env: packageManagerChildEnv(),
			stdio: json ? "ignore" : "inherit",
			shell: false,
			windowsHide: true,
			windowsVerbatimArguments: childInvocation.windowsVerbatimArguments,
		});
		child.once("error", reject);
		child.once("exit", (code) => {
			if (code === 0) resolve();
			else reject(new Error(`Update failed with exit code ${code ?? "unknown"}. Run: ${updateCommandFor(manager)}`));
		});
	});
	if (json) {
		printJson({ ok: true, packageManager: manager, command: updateCommandFor(manager) });
		return;
	}
	process.stdout.write("Phaseo CLI updated. Run `phaseo --version` to verify the installed version.\n");
}

async function maybePrintUpdateNotice(json: boolean) {
	if (json || process.env.PHASEO_DISABLE_UPDATE_CHECK === "1") return;
	const info = await getVersionInfo({ lookupLatest: true });
	if (!info.updateAvailable || !info.latestVersion) return;
	process.stdout.write(
		`\nUpdate available: ${CLI_VERSION} -> ${info.latestVersion}\nRun: ${info.updateCommand}\n`,
	);
}

export function shouldPrintUpdateNoticeForCommand(command: string[]): boolean {
	// Commands whose stdout is data (a credential, a CSV export) must not get a trailing notice.
	if (command[0] === "integrations" && command[1] === "credential") return false;
	return !(command[0] === "analytics" && command[1] === "export");
}

async function request(path: string, options: { method?: HttpMethod; body?: Record<string, unknown> } = {}) {
	const session = await getSessionAccessToken();
	return apiFetch(session.apiUrl, path, {
		method: options.method ?? "GET",
		accessToken: session.accessToken,
		...(options.body ? { body: JSON.stringify(options.body) } : {}),
	});
}

async function readAllStdin(): Promise<string> {
	if (input.isTTY) process.stderr.write("Reading from stdin. Paste the value, then press Ctrl+D (Ctrl+Z then Enter on Windows).\n");
	const chunks: Buffer[] = [];
	for await (const chunk of input) chunks.push(typeof chunk === "string" ? Buffer.from(chunk) : chunk);
	return Buffer.concat(chunks).toString("utf8");
}

async function askYesNo(question: string): Promise<boolean> {
	const prompt = createInterface({ input, output });
	try {
		return /^y(es)?$/i.test((await prompt.question(question)).trim());
	} finally {
		prompt.close();
	}
}

function managementDeps() {
	return {
		request: (path: string, options: { method: HttpMethod; body?: Record<string, unknown> }) => request(path, options),
		readStdin: readAllStdin,
		env: process.env,
		confirm: askYesNo,
		interactive: isInteractiveTerminal(),
		write: (text: string) => {
			process.stdout.write(text);
		},
	};
}

/** Writes human output that interpolates server strings, with terminal control characters removed. */
function writeServerText(text: string): void {
	process.stdout.write(sanitizeTerminalText(text));
}

export function renderList(items: any[], render: (item: any) => string): string {
	return items.map((item) => `${sanitizeTerminalText(render(item))}\n`).join("");
}

function printList(items: any[], render: (item: any) => string): void {
	process.stdout.write(renderList(items, render));
}

function printTable(items: any[], columns: TableColumn<any>[]): void {
	process.stdout.write(renderTable(items, columns));
}

/** "2026-11-16 21:41:37" in UTC, for table cells. */
export function formatTimestamp(value: unknown): string {
	if (typeof value !== "string" || !value) return "-";
	const date = new Date(value);
	if (Number.isNaN(date.getTime())) return value;
	return date.toISOString().replace("T", " ").slice(0, 19);
}

/** "$12.50" style money for table cells; amounts under a cent keep three significant digits. */
export function formatUsd(value: unknown): string {
	if (value === null || value === undefined || value === "") return "-";
	const amount = Number(value);
	if (!Number.isFinite(amount)) return "-";
	if (amount === 0) return "$0.00";
	const digits = Math.abs(amount) >= 0.01 ? { minimumFractionDigits: 2, maximumFractionDigits: 2 } : { maximumSignificantDigits: 3 };
	return new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", ...digits }).format(amount);
}

function formatCount(value: unknown): string {
	if (value === null || value === undefined || value === "") return "-";
	const amount = Number(value);
	return Number.isFinite(amount) ? new Intl.NumberFormat("en-US").format(amount) : "-";
}

function formatLatency(value: unknown): string {
	return value === null || value === undefined ? "-" : `${formatCount(value)} ms`;
}

function keyLimit(key: any): string {
	if (key.limit === null || key.limit === undefined) return "none";
	return `${formatUsd(key.limit)}${key.limit_reset ? ` ${key.limit_reset}` : ""}`;
}

function countRenderedLines(text: string): number {
	const normalized = text.replace(/\r/g, "");
	const trimmed = normalized.endsWith("\n") ? normalized.slice(0, -1) : normalized;
	return trimmed ? trimmed.split("\n").length : 0;
}

function clearRenderedBlock(lineCount: number) {
	if (!output.isTTY || lineCount <= 0) return;
	moveCursor(output, 0, -lineCount);
	cursorTo(output, 0);
	clearScreenDown(output);
}

function repaintBlock(text: string, previousLineCount: number): number {
	clearRenderedBlock(previousLineCount);
	output.write(text);
	return countRenderedLines(text);
}

function isInteractiveTerminal(): boolean {
	return Boolean(input.isTTY && output.isTTY);
}

export function renderOneTimeClientSecret(secret: unknown, showSecret: boolean): string {
	if (typeof secret !== "string" || !secret) return "";
	return showSecret
		? `Client secret: ${secret}\n`
		: "Client secret hidden. Re-run with --json or --show-secret to capture it once.\n";
}

function loginOptionIndex(method: LoginMethod): number {
	return LOGIN_METHOD_OPTIONS.findIndex((option) => option.value === method);
}

export function renderLoginBanner(terminalOptions: TerminalOptions = {}): string {
	const ui = terminalUi(terminalOptions);
	const wordmark = [
		"  _____  _                          ",
		" |  __ \\| |                         ",
		" | |__) | |__   __ _ ___  ___  ___  ",
		" |  ___/| '_ \\ / _` / __|/ _ \\/ _ \\ ",
		" | |    | | | | (_| \\__ \\  __/ (_) |",
		" |_|    |_| |_|\\__,_|___/\\___|\\___/ ",
		"                                    ",
	].join("\n");
	return [ui.brand(wordmark), "", ui.heading("Phaseo CLI"), ui.dim("Workspace control, keys, and routing tools from your terminal.")].join("\n");
}

export function renderLoginMenu(selectedIndex: number, defaultMethod: LoginMethod): string {
	const lines = [
		renderLoginBanner(),
		"",
		"Choose a login method.",
		"Use Up/Down arrows and Enter to continue.",
		"",
	];

	for (const [index, option] of LOGIN_METHOD_OPTIONS.entries()) {
		const isSelected = index === selectedIndex;
		const isDefault = option.value === defaultMethod;
		lines.push(`${isSelected ? ">" : " "} ${option.label}${isDefault ? " [default]" : ""}`);
		lines.push(`    ${option.description}`);
		lines.push("");
	}

	lines.push("Tip: Device Code is the safer choice in SSH, remote devboxes, and CI.");
	lines.push("Press Ctrl+C to cancel.");
	return lines.join("\n");
}

export function nextLoginMenuIndex(currentIndex: number, rawInput: string, optionCount: number): number {
	if (optionCount <= 0) return 0;
	switch (rawInput) {
		case "\u001b[A":
			return Math.max(0, currentIndex - 1);
		case "\u001b[B":
			return Math.min(optionCount - 1, currentIndex + 1);
		case "1":
			return 0;
		case "2":
			return Math.min(optionCount - 1, 1);
		default:
			return currentIndex;
	}
}

export function inspectCallbackRequest(
	requestUrl: URL,
	expectedState: string,
): CallbackInspection {
	const error = requestUrl.searchParams.get("error") || undefined;
	const errorDescription = requestUrl.searchParams.get("error_description") || undefined;
	const state = requestUrl.searchParams.get("state") || undefined;
	const code = requestUrl.searchParams.get("code") || undefined;
	if ((error || code) && state !== expectedState) {
		return { ok: false, pending: true };
	}
	if (error) {
		return { ok: false, error, errorDescription, state };
	}
	if (!code) {
		return { ok: false, pending: true };
	}
	return { ok: true, code, state };
}

export function renderCallbackPage(state: "pending" | "success" | "error"): string {
	const copy = state === "success"
		? {
			eyebrow: null,
			title: "Return to your terminal",
			description: "Phaseo CLI has received the approval. Your terminal will finish signing you in, and you can close this tab.",
			statusClass: "success",
			statusIcon: "<path d=\"m8.5 12.5 2.25 2.25 4.75-5\"/>",
		}
		: state === "error"
			? {
				eyebrow: "Authorization not completed",
				title: "Return to your terminal",
				description: "Phaseo CLI did not receive approval. Your terminal will show what happened and let you try again.",
				statusClass: "error",
				statusIcon: "<path d=\"m9 9 6 6m0-6-6 6\"/>",
			}
			: {
				eyebrow: "Waiting for authorization",
				title: "Finish in Phaseo",
				description: "Review the requested permissions and approve or deny access. Keep this tab open while authorization completes.",
				statusClass: "pending",
				statusIcon: "<circle cx=\"9\" cy=\"12\" r=\"1\" fill=\"currentColor\" stroke=\"none\"/><circle cx=\"12\" cy=\"12\" r=\"1\" fill=\"currentColor\" stroke=\"none\"/><circle cx=\"15\" cy=\"12\" r=\"1\" fill=\"currentColor\" stroke=\"none\"/>",
			};

	return `<!doctype html>
<html lang="en">
<head>
	<meta charset="utf-8">
	<meta name="viewport" content="width=device-width,initial-scale=1">
	<meta name="color-scheme" content="light dark">
	<title>${copy.title} · Phaseo CLI</title>
	<style>
		:root{font-family:"Segoe UI",system-ui,sans-serif;color:#18181b;background:#f4f4f5}
		*{box-sizing:border-box}
		body{min-height:100vh;margin:0;display:grid;place-items:center;padding:24px;background:radial-gradient(circle at 50% 20%,#fff 0,#f4f4f5 52%,#e4e4e7 100%)}
		main{width:min(100%,520px);overflow:hidden;border:1px solid #e4e4e7;border-radius:16px;background:rgba(255,255,255,.92);box-shadow:0 24px 70px rgba(24,24,27,.12)}
		header{display:flex;align-items:center;gap:12px;padding:20px 22px;border-bottom:1px solid #e4e4e7}
		.mark{display:grid;place-items:center;width:36px;height:36px;border-radius:8px;background:#18181b;color:#fff}
		.brand{font-size:14px;font-weight:650;letter-spacing:-.01em}.product{margin-top:2px;color:#71717a;font-size:12px}
		.content{padding:42px 36px 38px;text-align:center}
		.status{display:grid;place-items:center;width:52px;height:52px;margin:0 auto 22px;border-radius:999px}
		.status svg{width:25px;height:25px;fill:none;stroke:currentColor;stroke-width:2;stroke-linecap:round;stroke-linejoin:round}
		.status.success{color:#047857;background:#d1fae5}.status.error{color:#be123c;background:#ffe4e6}.status.pending{color:#52525b;background:#e4e4e7}
		.eyebrow{margin:0 0 8px;color:#71717a;font-size:12px;font-weight:650;letter-spacing:.08em;text-transform:uppercase}
		h1{margin:0;color:#18181b;font-size:28px;line-height:1.15;letter-spacing:-.035em}
		.description{max-width:390px;margin:14px auto 0;color:#52525b;font-size:15px;line-height:1.65}
		footer{display:flex;align-items:center;justify-content:center;gap:7px;padding:14px 20px;border-top:1px solid #e4e4e7;color:#71717a;font-size:12px}
		.local{width:7px;height:7px;border-radius:999px;background:#10b981;box-shadow:0 0 0 3px #d1fae5}
		@media (prefers-color-scheme:dark){:root{color:#fafafa;background:#09090b}body{background:radial-gradient(circle at 50% 20%,#27272a 0,#18181b 48%,#09090b 100%)}main{border-color:#3f3f46;background:rgba(24,24,27,.94);box-shadow:0 24px 70px rgba(0,0,0,.45)}header,footer{border-color:#3f3f46}.mark{background:#fafafa;color:#18181b}.product,.eyebrow,footer{color:#a1a1aa}h1{color:#fafafa}.description{color:#d4d4d8}.status.success{color:#6ee7b7;background:#064e3b}.status.error{color:#fda4af;background:#4c0519}.status.pending{color:#d4d4d8;background:#3f3f46}.local{box-shadow:0 0 0 3px #064e3b}}
	</style>
</head>
<body>
	<main>
		<header>
			<div class="mark" aria-hidden="true"><svg viewBox="0 0 64 64" width="27" height="27"><path fill="currentColor" d="M19.857 56H13V8h6.857v48ZM31.72 8c6.217 0 11.109 1.486 14.675 4.457 3.565 2.971 5.348 7.063 5.348 12.274s-1.783 9.303-5.348 12.275c-3.566 2.971-8.458 4.457-14.675 4.457h-8.435v-5.966h8.23c4.342 0 7.656-.915 9.942-2.743 2.286-1.874 3.429-4.548 3.429-8.023s-1.143-6.125-3.429-7.954c-2.286-1.874-5.6-2.811-9.942-2.811h-8.23V8h8.435Z"/></svg></div>
			<div><div class="brand">Phaseo</div><div class="product">Command line interface</div></div>
		</header>
		<section class="content">
			<div class="status ${copy.statusClass}" aria-hidden="true"><svg viewBox="0 0 24 24">${copy.statusIcon}</svg></div>
			${copy.eyebrow ? `<p class="eyebrow">${copy.eyebrow}</p>` : ""}
			<h1>${copy.title}</h1>
			<p class="description">${copy.description}</p>
		</section>
		<footer><span class="local"></span>Secure local callback from Phaseo CLI</footer>
	</main>
</body>
</html>`;
}

export function validateLoopbackRedirectUri(value: string): string {
	const url = new URL(value);
	const loopback = url.hostname === "127.0.0.1" || url.hostname === "::1" || url.hostname === "[::1]" || url.hostname === "localhost";
	if (url.protocol !== "http:" || !loopback || url.pathname !== "/callback" || url.username || url.password || url.search || url.hash) {
		throw new Error("Browser redirect URI must be an HTTP loopback /callback URL");
	}
	return url.toString();
}

export function callbackListenHost(redirectUri: string): string {
	const hostname = new URL(redirectUri).hostname;
	return hostname === "[::1]" ? "::1" : hostname;
}

function resolveLoginMethod(flags: Record<string, string | boolean>, json: boolean): LoginMethod {
	if (flagBool(flags, "browser")) return "browser";
	if (flagBool(flags, "device-code")) return "device";
	const raw = flagString(flags, "method");
	if (raw) {
		if (raw === "browser" || raw === "device") return raw;
		throw new Error("--method must be browser or device");
	}
	if (json || !isInteractiveTerminal() || prefersDeviceCodeByEnvironment()) {
		return "device";
	}
	return "browser";
}

async function chooseLoginMethod(flags: Record<string, string | boolean>, json: boolean): Promise<LoginMethod> {
	const preset = flagString(flags, "method") ?? (flagBool(flags, "browser") ? "browser" : flagBool(flags, "device-code") ? "device" : undefined);
	if (preset || json || !isInteractiveTerminal() || prefersDeviceCodeByEnvironment()) {
		return resolveLoginMethod(flags, json);
	}
	const defaultMethod = resolveLoginMethod(flags, json);
	if (typeof input.setRawMode === "function") {
		return new Promise<LoginMethod>((resolve, reject) => {
			let selectedIndex = Math.max(0, loginOptionIndex(defaultMethod));
			let renderedLines = 0;

			const finish = (result: { method?: LoginMethod; error?: Error }) => {
				input.off("data", handleKeypress);
				if (typeof input.setRawMode === "function") {
					input.setRawMode(false);
				}
				input.pause();
				output.write("\x1b[?25h");
				clearRenderedBlock(renderedLines);
				if (result.error) {
					reject(result.error);
					return;
				}
				resolve(result.method ?? defaultMethod);
			};

			const render = () => {
				renderedLines = repaintBlock(`${renderLoginMenu(selectedIndex, defaultMethod)}\n`, renderedLines);
			};

			const handleKeypress = (chunk: Buffer | string) => {
				const rawInput = chunk.toString("utf8");
				if (rawInput === "\u0003") {
					finish({ error: new Error("Login cancelled.") });
					return;
				}
				if (rawInput === "\r" || rawInput === "\n") {
					finish({ method: LOGIN_METHOD_OPTIONS[selectedIndex]?.value ?? defaultMethod });
					return;
				}
				const nextIndex = nextLoginMenuIndex(selectedIndex, rawInput, LOGIN_METHOD_OPTIONS.length);
				if (nextIndex !== selectedIndex) {
					selectedIndex = nextIndex;
					render();
				}
			};

			input.setRawMode(true);
			input.resume();
			output.write("\x1b[?25l");
			render();
			input.on("data", handleKeypress);
		});
	}
	const prompt = createInterface({ input, output });
	try {
		const defaultChoice = defaultMethod === "device" ? "2" : "1";
		const answer = (
			await prompt.question(
				`Login method: [1] Sign in with Phaseo  [2] Sign in with Device Code (default ${defaultChoice}): `,
			)
		).trim();
		if (!answer) return defaultMethod;
		if (answer === "2" || /^device$/i.test(answer)) return "device";
		return "browser";
	} finally {
		prompt.close();
	}
}

function createCallbackServer(args: { redirectUri: string; expectedState: string }) {
	const redirect = new URL(args.redirectUri);
	const host = callbackListenHost(args.redirectUri);
	const port = redirect.port ? Number(redirect.port) : 8976;
	const callbackPath = redirect.pathname || "/";
	let settled = false;
	let activeRedirectUri = redirect.toString();
	let resolveCallback: (value: CallbackOutcome) => void = () => undefined;
	const waitForCallback = new Promise<CallbackOutcome>((resolve) => {
		resolveCallback = resolve;
	});
	const timeout = setTimeout(() => {
		finish({ ok: false, error: "login_timeout", errorDescription: "Browser login timed out after 10 minutes" });
	}, 10 * 60 * 1000);
	timeout.unref();

	function finish(value: CallbackOutcome) {
		if (settled) return;
		settled = true;
		clearTimeout(timeout);
		resolveCallback(value);
	}

	const server = createServer((req: IncomingMessage, res: ServerResponse) => {
		const requestUrl = new URL(req.url || "/", args.redirectUri);
		if (requestUrl.pathname !== callbackPath) {
			res.statusCode = 404;
			res.end("Not found");
			return;
		}
		const outcome = inspectCallbackRequest(requestUrl, args.expectedState);
		if ("pending" in outcome) {
			res.statusCode = 200;
			res.setHeader("content-type", "text/html; charset=utf-8");
			res.setHeader("cache-control", "no-store");
			res.setHeader("content-security-policy", "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'");
			res.setHeader("referrer-policy", "no-referrer");
			res.setHeader("x-content-type-options", "nosniff");
			res.end(renderCallbackPage("pending"));
			return;
		}
		finish(outcome);
		res.statusCode = 200;
		res.setHeader("content-type", "text/html; charset=utf-8");
		res.setHeader("cache-control", "no-store");
		res.setHeader("content-security-policy", "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'");
		res.setHeader("referrer-policy", "no-referrer");
		res.setHeader("x-content-type-options", "nosniff");
		res.end(renderCallbackPage(outcome.ok ? "success" : "error"));
	});

	return {
		start: async () =>
			new Promise<void>((resolve, reject) => {
				server.once("error", reject);
				server.listen(port, host, () => {
					server.off("error", reject);
					const address = server.address();
					if (address && typeof address === "object") {
						const active = new URL(redirect);
						active.port = String(address.port);
						activeRedirectUri = active.toString();
					}
					resolve();
				});
			}),
		getRedirectUri: () => activeRedirectUri,
		waitForCallback,
		close: async () =>
			new Promise<void>((resolve) => {
				server.close(() => resolve());
			}),
	};
}

async function completeLogin(apiRoot: string, tokens: {
	access_token: string;
	refresh_token: string;
	expires_in: number;
	scope?: string;
}, json: boolean) {
	const { carried, revokeFailures } = await integrationCredentialsForNewLogin(await readSession(), { apiUrl: apiRoot, accessToken: tokens.access_token });
	await writeSession({
		accessToken: tokens.access_token,
		refreshToken: tokens.refresh_token,
		expiresAt: Date.now() + Number(tokens.expires_in ?? 900) * 1000,
		apiUrl: apiRoot,
		scope: tokens.scope,
		...carried,
	});
	if (revokeFailures.length > 0) {
		process.stderr.write(`${terminalUi({ isTTY: Boolean(process.stderr.isTTY) }).warning(`Could not revoke ${revokeFailures.length} integration key(s) from the previous session: ${revokeFailures.map((id) => sanitizeTerminalText(id)).join(", ")}. Delete them with phaseo keys delete <id>.`)}\n`);
	}
	if (json) {
		printJson({ ok: true, logged_in: true, api_url: apiRoot, scope: tokens.scope ?? null });
	} else {
		process.stdout.write("Logged in to Phaseo.\n");
	}
}

function requestedLoginScope(flags: Record<string, string | boolean>): string {
	return parseScopeArgument(flagString(flags, "scopes"));
}

async function loginWithDeviceCode(apiRoot: string, flags: Record<string, string | boolean>, json: boolean) {
	const scope = requestedLoginScope(flags);
	const device = await startDeviceLogin(apiRoot, scope);
	if (json) {
		printJson({
			status: "authorization_required",
			user_code: device.user_code,
			verification_uri: device.verification_uri,
			verification_uri_complete: device.verification_uri_complete,
			expires_in: device.expires_in,
		});
	} else {
		process.stdout.write("Authorize Phaseo CLI\n\n");
		process.stdout.write(`Open: ${sanitizeTerminalText(String(device.verification_uri_complete))}\n`);
		process.stdout.write(`Code: ${sanitizeTerminalText(String(device.user_code))}\n\n`);
		process.stdout.write("Waiting for approval...\n");
	}

	const deadline = Date.now() + Number(device.expires_in) * 1000;
	let intervalMs = Math.max(1, Number(device.interval ?? 5)) * 1000;
	while (Date.now() < deadline) {
		await sleep(intervalMs);
		try {
			const tokens = await pollDeviceToken(apiRoot, device.device_code);
			await completeLogin(apiRoot, tokens, json);
			return;
		} catch (error: any) {
			if (error?.code === "authorization_pending") continue;
			if (error?.code === "slow_down") {
				intervalMs += 5_000;
				continue;
			}
			throw error;
		}
	}
	throw new Error("Device login expired. Run `phaseo login` again.");
}

async function loginWithBrowser(apiRoot: string, flags: Record<string, string | boolean>) {
	const redirectUri = validateLoopbackRedirectUri(
		flagString(flags, "redirect-uri") ?? "http://127.0.0.1:0/callback",
	);
	const state = randomBase64Url(24);
	const codeVerifier = randomBase64Url(32);
	const codeChallenge = sha256Base64Url(codeVerifier);
	const callbackServer = createCallbackServer({ redirectUri, expectedState: state });
	await callbackServer.start();
	try {
		const activeRedirectUri = callbackServer.getRedirectUri();
		const scope = requestedLoginScope(flags);
		const authUrl = authorizeUrl(apiRoot, {
			clientId: "phaseo_cli",
			redirectUri: activeRedirectUri,
			scope,
			state,
			codeChallenge,
		});
		const didOpen = openUrl(authUrl);
		process.stdout.write("Sign in with Phaseo\n\n");
		process.stdout.write(`Open: ${authUrl}\n\n`);
		if (!didOpen) {
			process.stdout.write("Browser auto-open was unavailable, so use the URL above.\n");
		}
		process.stdout.write("Waiting for browser sign-in...\n");
		const callback = await callbackServer.waitForCallback;
		if (!callback.ok) {
			const failure = callback as Extract<CallbackOutcome, { ok: false }>;
			throw new Error(failure.errorDescription ?? failure.error);
		}
		const tokens = await exchangeAuthorizationCode(apiRoot, {
			code: callback.code,
			redirectUri: activeRedirectUri,
			codeVerifier,
		});
		await completeLogin(apiRoot, tokens, false);
	} finally {
		await callbackServer.close();
	}
}

async function login(flags: Record<string, string | boolean>) {
	const apiRoot = normalizeApiRoot(flagString(flags, "api-url"));
	const customHost = assertApiRootAllowed(apiRoot, { allowCustom: flagBool(flags, "allow-custom-api-url") });
	if (customHost) {
		process.stderr.write(`${terminalUi({ isTTY: Boolean(process.stderr.isTTY) }).warning(`Signing in to a custom Phaseo API host: ${sanitizeTerminalText(customHost)}. Your session and later commands will use this host.`)}\n`);
	}
	const json = flagBool(flags, "json");
	const method = await chooseLoginMethod(flags, json);
	if (json && method === "browser") {
		throw new Error(
			"Browser login is interactive and requires user action in the browser, so it cannot produce immediate JSON output with --json. Use --method device instead.",
		);
	}
	if (method === "browser") {
		return loginWithBrowser(apiRoot, flags);
	}
	return loginWithDeviceCode(apiRoot, flags, json);
}

async function logout(flags: Record<string, string | boolean>) {
	let session = await readSession();
	let integrationCredentialRevoked = false;
	if (session?.integrationGatewayKeyId || Object.keys(session?.integrationGatewayCredentials ?? {}).length > 0) {
		try {
			integrationCredentialRevoked = await revokeIntegrationGatewayCredential();
			session = await readSession();
		} catch {
			integrationCredentialRevoked = false;
		}
	}
	let revoked = false;
	if (session?.refreshToken) {
		try {
			await revokeRefreshToken(session.apiUrl, session.refreshToken);
			revoked = true;
		} catch {
			revoked = false;
		}
	}
	await clearSession();
	if (flagBool(flags, "json")) {
		printJson({ ok: true, logged_in: false, refresh_token_revoked: revoked, integration_credential_revoked: integrationCredentialRevoked });
	} else {
		process.stdout.write(revoked ? "Logged out of Phaseo and revoked the session.\n" : "Logged out of Phaseo.\n");
	}
}

export function renderWhoami(body: any, apiUrl: string): string {
	const data = body?.data ?? {};
	const lines = [terminalValue(data.user?.email ?? data.user?.id)];
	if (isCustomApiRoot(apiUrl)) lines.push(`API host: ${terminalValue(new URL(apiUrl).host)} (not the default Phaseo API)`);
	lines.push(`Current workspace: ${terminalValue(data.current_workspace_id)}`);
	if (Array.isArray(data.workspaces) && data.workspaces.length) {
		lines.push("", "Workspaces:");
		for (const workspace of data.workspaces) {
			const marker = workspace.current ? "*" : " ";
			lines.push(`${marker} ${terminalValue(workspace.name ?? workspace.id)} (${terminalValue(workspace.role)}) ${terminalValue(workspace.id)}`);
		}
	}
	return `${lines.join("\n")}\n`;
}

async function whoami(flags: Record<string, string | boolean>) {
	const session = await getSessionAccessToken();
	const body = await request("/me");
	if (flagBool(flags, "json")) {
		return printJson(isCustomApiRoot(session.apiUrl) && body && typeof body === "object" ? { ...body, api_url: session.apiUrl } : body);
	}
	process.stdout.write(renderWhoami(body, session.apiUrl));
}

// --workspace on the keys commands: another workspace where the signed-in person is an owner or admin.
function keysWorkspaceId(flags: Record<string, string | boolean>) {
	return resolveWorkspaceFlag(flags, async () => {
		const body = await request("/me");
		return Array.isArray(body?.data?.workspaces) ? body.data.workspaces : [];
	});
}

async function listKeys(flags: Record<string, string | boolean>) {
	const body = await request(appendQuery("/keys", {
		workspace_id: await keysWorkspaceId(flags),
		limit: flagString(flags, "limit"),
		offset: flagString(flags, "offset"),
		include_disabled: flagBool(flags, "include-disabled") || undefined,
	}));
	if (flagBool(flags, "json")) return printJson(body);
	printTable(body.data ?? [], [
		{ header: "STATUS", value: (key) => key.disabled ? "paused" : key.status ?? "active" },
		{ header: "NAME", value: (key) => key.name ?? key.label, shrink: true, link: () => keysPageUrl() },
		{ header: "PREFIX", value: (key) => key.prefix },
		{ header: "LIMIT", value: keyLimit, align: "right" },
		{ header: "USED", value: (key) => formatUsd(key.usage), align: "right" },
		{ header: "LAST USED (UTC)", value: (key) => formatTimestamp(key.last_used_at) },
		{ header: "ID", value: (key) => key.id },
	]);
}

async function createKey(flags: Record<string, string | boolean>) {
	const name = flagString(flags, "name");
	if (!name) throw new Error("`--name` is required");
	const workspaceId = await keysWorkspaceId(flags);
	const body = await request("/keys", {
		method: "POST",
		body: compact({
			name,
			workspace_id: workspaceId,
			limit: flagNumber(flags, "limit"),
			limit_reset: flagString(flags, "limit-reset"),
			expires_at: flagString(flags, "expires-at"),
			disabled: flagBool(flags, "disabled") || undefined,
		}),
	});
	if (flagBool(flags, "json")) return printJson(body);
	const key = body.data;
	writeServerText(`Created API key: ${key.name ?? name}\n`);
	writeServerText(`ID: ${key.id}\n`);
	writeServerText(`Prefix: ${key.prefix ?? "unknown"}\n`);
	if (flagBool(flags, "show-secret")) writeServerText(`Key: ${key.key}\n`);
	else process.stdout.write("Secret hidden. Re-run with --json or --show-secret if an agent needs to capture it.\n");
}

async function getKey(id: string | undefined, flags: Record<string, string | boolean>) {
	if (!id) throw new Error("Key id or hash is required");
	const body = await request(appendQuery(`/keys/${encodeURIComponent(id)}`, { workspace_id: await keysWorkspaceId(flags) }));
	if (flagBool(flags, "json")) return printJson(body);
	const key = body.data;
	writeServerText(`${key.name ?? key.id}\nStatus: ${key.disabled ? "disabled" : "active"}\nID: ${key.id}\nPrefix: ${key.prefix ?? "unknown"}\n`);
}

async function updateKey(id: string | undefined, flags: Record<string, string | boolean>) {
	if (!id) throw new Error("Key id or hash is required");
	const body = await request(appendQuery(`/keys/${encodeURIComponent(id)}`, { workspace_id: await keysWorkspaceId(flags) }), {
		method: "PATCH",
		body: compact({
			name: flagString(flags, "name"),
			disabled: flags.disabled === undefined ? undefined : flagBool(flags, "disabled"),
			limit: flagNumber(flags, "limit"),
			limit_reset: flagString(flags, "limit-reset"),
			expires_at: flagString(flags, "expires-at"),
			ip_allowlist: flagString(flags, "ip-allowlist") === undefined ? undefined : parseIpAllowlist(flagString(flags, "ip-allowlist")!),
		}),
	});
	if (flagBool(flags, "json")) return printJson(body);
	writeServerText(`Updated API key:${body.data.name ?? body.data.id}\n`);
}

async function deleteKey(id: string | undefined, flags: Record<string, string | boolean>) {
	if (!id) throw new Error("Key id or hash is required");
	const body = await request(appendQuery(`/keys/${encodeURIComponent(id)}`, { workspace_id: await keysWorkspaceId(flags) }), { method: "DELETE" });
	if (flagBool(flags, "json")) return printJson(body);
	process.stdout.write("Deleted API key.\n");
}

async function currentKey(flags: Record<string, string | boolean>) {
	const body = await request("/key");
	if (flagBool(flags, "json")) return printJson(body);
	writeServerText(`${body.data.name ?? body.data.prefix ?? body.data.id}\n`);
	writeServerText(`ID: ${body.data.id}\n`);
	writeServerText(`Workspace: ${body.data.workspace_id}\n`);
	writeServerText(`Status: ${body.data.status}\n`);
	writeServerText(`Expires: ${body.data.expires_at ?? "never"}\n`);
}

async function listWorkspaces(flags: Record<string, string | boolean>) {
	const body = await request(appendQuery("/workspaces", { limit: flagString(flags, "limit"), offset: flagString(flags, "offset") }));
	if (flagBool(flags, "json")) return printJson(body);
	printTable(body.data ?? [], [
		{ header: "NAME", value: (workspace) => workspace.name, shrink: true },
		{ header: "SLUG", value: (workspace) => workspace.slug, shrink: true },
		{ header: "CREATED", value: (workspace) => formatTimestamp(workspace.created_at).slice(0, 10) },
		{ header: "ID", value: (workspace) => workspace.id },
	]);
}

async function createWorkspace(flags: Record<string, string | boolean>) {
	const name = flagString(flags, "name");
	if (!name) throw new Error("`--name` is required");
	const body = await request("/workspaces", { method: "POST", body: compact({ name, slug: flagString(flags, "slug") }) });
	if (flagBool(flags, "json")) return printJson(body);
	writeServerText(`Created workspace: ${body.data.name} (${body.data.id})\n`);
}

async function getWorkspace(id: string | undefined, flags: Record<string, string | boolean>) {
	if (!id) throw new Error("Workspace id or slug is required");
	const body = await request(`/workspaces/${encodeURIComponent(id)}`);
	if (flagBool(flags, "json")) return printJson(body);
	writeServerText(`${body.data.name ?? body.data.id}\nSlug: ${body.data.slug ?? ""}\nID: ${body.data.id}\n`);
}

async function updateWorkspace(id: string | undefined, flags: Record<string, string | boolean>) {
	if (!id) throw new Error("Workspace id or slug is required");
	const body = await request(`/workspaces/${encodeURIComponent(id)}`, {
		method: "PATCH",
		body: compact({ name: flagString(flags, "name"), slug: flagString(flags, "slug") }),
	});
	if (flagBool(flags, "json")) return printJson(body);
	writeServerText(`Updated workspace: ${body.data.name ?? body.data.id}\n`);
}

async function deleteWorkspace(id: string | undefined, flags: Record<string, string | boolean>) {
	if (!id) throw new Error("Workspace id or slug is required");
	const body = await request(`/workspaces/${encodeURIComponent(id)}`, { method: "DELETE" });
	if (flagBool(flags, "json")) return printJson(body);
	process.stdout.write("Deleted workspace.\n");
}

async function listWorkspaceMembers(id: string | undefined, flags: Record<string, string | boolean>) {
	if (!id) throw new Error("Workspace id or slug is required");
	const body = await request(`/workspaces/${encodeURIComponent(id)}/members`);
	if (flagBool(flags, "json")) return printJson(body);
	printTable(body.data ?? [], [
		{ header: "ROLE", value: (member) => member.role ?? "member" },
		{ header: "NAME", value: (member) => member.display_name ?? member.email, shrink: true },
		{ header: "USER ID", value: (member) => member.user_id },
	]);
}

async function addWorkspaceMembers(id: string | undefined, flags: Record<string, string | boolean>) {
	if (!id) throw new Error("Workspace id or slug is required");
	const userIds = (flagString(flags, "user-ids") ?? "")
		.split(",")
		.map((value) => value.trim())
		.filter(Boolean);
	if (!userIds.length) throw new Error("--user-ids is required");
	const body = await request(`/workspaces/${encodeURIComponent(id)}/members/add`, {
		method: "POST",
		body: compact({
			user_ids: userIds,
			role: flagString(flags, "role"),
		}),
	});
	if (flagBool(flags, "json")) return printJson(body);
	writeServerText(`Added ${body.added_count ?? userIds.length} member(s) to workspace.\n`);
}

async function removeWorkspaceMembers(id: string | undefined, flags: Record<string, string | boolean>) {
	if (!id) throw new Error("Workspace id or slug is required");
	const userIds = (flagString(flags, "user-ids") ?? "")
		.split(",")
		.map((value) => value.trim())
		.filter(Boolean);
	if (!userIds.length) throw new Error("--user-ids is required");
	const body = await request(`/workspaces/${encodeURIComponent(id)}/members/remove`, {
		method: "POST",
		body: { user_ids: userIds },
	});
	if (flagBool(flags, "json")) return printJson(body);
	writeServerText(`Removed ${body.removed_count ?? 0} member(s) from workspace.\n`);
}

function buildPresetConfig(flags: Record<string, string | boolean>): Record<string, unknown> {
	const config = parseJsonFlag(flags, "config-json");
	const model = flagString(flags, "model");
	if (model) config.models = [model];
	const systemPrompt = flagString(flags, "system-prompt");
	if (systemPrompt) config.system_prompt = systemPrompt;
	const routingMode = flagString(flags, "routing-mode");
	if (routingMode) config.routing_mode = routingMode;
	return config;
}

async function listPresets(flags: Record<string, string | boolean>) {
	const body = await request(appendQuery("/presets", { limit: flagString(flags, "limit"), offset: flagString(flags, "offset"), visibility: flagString(flags, "visibility") }));
	if (flagBool(flags, "json")) return printJson(body);
	printTable(body.data ?? [], [
		{ header: "NAME", value: (preset) => preset.name, shrink: true },
		{ header: "VISIBILITY", value: (preset) => preset.visibility ?? "team" },
		{ header: "ID", value: (preset) => preset.id },
	]);
}

async function createPreset(flags: Record<string, string | boolean>) {
	const name = flagString(flags, "name");
	if (!name) throw new Error("`--name` is required");
	const body = await request("/presets", {
		method: "POST",
		body: compact({
			name,
			slug: flagString(flags, "slug"),
			description: flagString(flags, "description"),
			visibility: flagString(flags, "visibility"),
			config: buildPresetConfig(flags),
		}),
	});
	if (flagBool(flags, "json")) return printJson(body);
	writeServerText(`Created preset: ${body.data.name} (${body.data.id})\n`);
}

async function getPreset(id: string | undefined, flags: Record<string, string | boolean>) {
	if (!id) throw new Error("Preset id, slug, or name is required");
	const body = await request(`/presets/${encodeURIComponent(id)}`);
	if (flagBool(flags, "json")) return printJson(body);
	writeServerText(`${body.data.name ?? body.data.id}\nVisibility: ${body.data.visibility}\nID: ${body.data.id}\n`);
}

async function updatePreset(id: string | undefined, flags: Record<string, string | boolean>) {
	if (!id) throw new Error("Preset id, slug, or name is required");
	const body = await request(`/presets/${encodeURIComponent(id)}`, {
		method: "PATCH",
		body: compact({
			name: flagString(flags, "name"),
			slug: flagString(flags, "slug"),
			description: flagString(flags, "description"),
			visibility: flagString(flags, "visibility"),
			config: buildPresetConfig(flags),
		}),
	});
	if (flagBool(flags, "json")) return printJson(body);
	writeServerText(`Updated preset: ${body.data.name ?? body.data.id}\n`);
}

async function deletePreset(id: string | undefined, flags: Record<string, string | boolean>) {
	if (!id) throw new Error("Preset id, slug, or name is required");
	const body = await request(`/presets/${encodeURIComponent(id)}`, { method: "DELETE" });
	if (flagBool(flags, "json")) return printJson(body);
	process.stdout.write("Deleted preset.\n");
}

async function settingsGet(flags: Record<string, string | boolean>) {
	const body = await request("/settings");
	if (flagBool(flags, "json")) return printJson(body);
	const settings = body.data ?? {};
	writeServerText(`Routing: ${settings.routing_mode ?? "balanced"}\n`);
	writeServerText(`Beta channel: ${Boolean(settings.beta_channel_enabled)}\n`);
	writeServerText(`Alpha channel: ${Boolean(settings.alpha_channel_enabled)}\n`);
	writeServerText(`Response healing: ${Boolean(settings.response_healing_enabled)}\n`);
	writeServerText(`BYOK fallback: ${Boolean(settings.byok_fallback_enabled)}\n`);
}

async function settingsUpdate(flags: Record<string, string | boolean>) {
	const patch = parseJsonFlag(flags, "body-json");
	const routingMode = flagString(flags, "routing-mode");
	if (routingMode) patch.routing_mode = routingMode;
	if (flags["beta-channel"] !== undefined) patch.beta_channel_enabled = flagBool(flags, "beta-channel");
	if (flags["alpha-channel"] !== undefined) patch.alpha_channel_enabled = flagBool(flags, "alpha-channel");
	if (flags["response-healing"] !== undefined) patch.response_healing_enabled = flagBool(flags, "response-healing");
	if (flags["byok-fallback"] !== undefined) patch.byok_fallback_enabled = flagBool(flags, "byok-fallback");
	if (Object.keys(patch).length === 0) throw new Error("Provide --routing-mode, another settings flag, or --body-json");
	const body = await request("/settings", { method: "PATCH", body: patch });
	if (flagBool(flags, "json")) return printJson(body);
	process.stdout.write("Updated workspace settings.\n");
}

async function dataContributionGet(flags: Record<string, string | boolean>) {
	const body = await request("/data-contribution");
	if (flagBool(flags, "json")) return printJson(body);
	const data = body.data ?? {};
	writeServerText(`Contribution: ${data.enabled ? "enabled" : "disabled"}\n`);
	writeServerText(`Discount: ${Number(data.discountBps ?? 0) / 100}%\n`);
	writeServerText(`Redacted I/O retention: ${Number(data.sampleRateBps ?? 0) / 100}%\n`);
	writeServerText(`Classifier submission: ${Number(data.classifierSampleRateBps ?? 0) / 100}%\n`);
	writeServerText(`Contributions (30d): ${Number(data.last30Days?.contributions ?? 0)}\n`);
	writeServerText(`Discount earned (30d): ${formatMoneyFromNanos(data.last30Days?.discountNanos)}\n`);
	const classifiers = Array.isArray(data.classifiers) ? data.classifiers : [];
	writeServerText(`Classifiers: ${classifiers.length}\n`);
	for (const classifier of classifiers) {
		writeServerText(`  ${classifier.enabled ? "on" : "off"} ${classifier.name} (${classifier.slug}) ${classifier.id}\n`);
	}
}

async function dataContributionConsent(enabled: boolean, flags: Record<string, string | boolean>) {
	const body = await request("/data-contribution/consent", {
		method: "PATCH",
		body: compact({ enabled, reason: flagString(flags, "reason") }),
	});
	if (flagBool(flags, "json")) return printJson(body);
	process.stdout.write(enabled
		? "Enabled 1% discounted data contribution with 100% redacted retention and independently sampled classification.\n"
		: "Disabled data contribution. New requests will no longer be retained, classified, or discounted.\n");
}

async function createDataClassifier(flags: Record<string, string | boolean>) {
	const name = flagString(flags, "name");
	if (!name) throw new Error("`--name` is required");
	const payload = parseJsonFlag(flags, "body-json");
	payload.name = name;
	const body = await request("/data-contribution/classifiers", { method: "POST", body: payload });
	if (flagBool(flags, "json")) return printJson(body);
	writeServerText(`Created classifier: ${body.data.name} (${body.data.id})\n`);
}

async function updateDataClassifier(id: string | undefined, flags: Record<string, string | boolean>) {
	if (!id) throw new Error("Classifier id is required");
	const payload = parseJsonFlag(flags, "body-json");
	const body = await request(`/data-contribution/classifiers/${encodeURIComponent(id)}`, { method: "PATCH", body: payload });
	if (flagBool(flags, "json")) return printJson(body);
	writeServerText(`Updated classifier: ${body.data.name} (${body.data.id})\n`);
}

async function deleteDataClassifier(id: string | undefined, flags: Record<string, string | boolean>) {
	if (!id) throw new Error("Classifier id is required");
	const body = await request(`/data-contribution/classifiers/${encodeURIComponent(id)}`, { method: "DELETE" });
	if (flagBool(flags, "json")) return printJson(body);
	process.stdout.write("Deleted classifier.\n");
}

async function listGuardrails(flags: Record<string, string | boolean>) {
	const body = await request(appendQuery("/guardrails", { limit: flagString(flags, "limit"), offset: flagString(flags, "offset") }));
	if (flagBool(flags, "json")) return printJson(body);
	printTable(body.data ?? [], [
		{ header: "STATUS", value: (guardrail) => guardrail.enabled === false ? "off" : "on" },
		{ header: "NAME", value: (guardrail) => guardrail.name, shrink: true },
		{ header: "ID", value: (guardrail) => guardrail.id },
	]);
}

async function createGuardrail(flags: Record<string, string | boolean>) {
	const name = flagString(flags, "name");
	if (!name) throw new Error("`--name` is required");
	const payload = parseJsonFlag(flags, "body-json");
	payload.name = name;
	if (flagString(flags, "description")) payload.description = flagString(flags, "description");
	const body = await request("/guardrails", { method: "POST", body: payload });
	if (flagBool(flags, "json")) return printJson(body);
	writeServerText(`Created guardrail: ${body.data.name ?? body.data.id} (${body.data.id})\n`);
}

async function getGuardrail(id: string | undefined, flags: Record<string, string | boolean>) {
	if (!id) throw new Error("Guardrail id is required");
	const body = await request(`/guardrails/${encodeURIComponent(id)}`);
	if (flagBool(flags, "json")) return printJson(body);
	writeServerText(`${body.data.name ?? body.data.id}\nEnabled: ${body.data.enabled !== false}\nID: ${body.data.id}\nKeys: ${(body.data.key_ids ?? []).join(", ")}\n`);
}

async function updateGuardrail(id: string | undefined, flags: Record<string, string | boolean>) {
	if (!id) throw new Error("Guardrail id is required");
	const payload = parseJsonFlag(flags, "body-json");
	if (flagString(flags, "name")) payload.name = flagString(flags, "name");
	if (flags.enabled !== undefined) payload.enabled = flagBool(flags, "enabled");
	if (Object.keys(payload).length === 0) throw new Error("Provide --body-json or a supported flag");
	const body = await request(`/guardrails/${encodeURIComponent(id)}`, { method: "PATCH", body: payload });
	if (flagBool(flags, "json")) return printJson(body);
	writeServerText(`Updated guardrail: ${body.data.name ?? body.data.id}\n`);
}

async function deleteGuardrail(id: string | undefined, flags: Record<string, string | boolean>) {
	if (!id) throw new Error("Guardrail id is required");
	const body = await request(`/guardrails/${encodeURIComponent(id)}`, { method: "DELETE" });
	if (flagBool(flags, "json")) return printJson(body);
	process.stdout.write("Deleted guardrail.\n");
}

async function setGuardrailKeys(id: string | undefined, flags: Record<string, string | boolean>) {
	if (!id) throw new Error("Guardrail id is required");
	const keyIds = (flagString(flags, "key-ids") ?? "")
		.split(",")
		.map((value) => value.trim())
		.filter(Boolean);
	const body = await request(`/guardrails/${encodeURIComponent(id)}/keys`, { method: "PUT", body: { key_ids: keyIds } });
	if (flagBool(flags, "json")) return printJson(body);
	writeServerText(`Assigned ${keyIds.length} key(s) to guardrail.\n`);
}

async function listGuardrailKeys(id: string | undefined, flags: Record<string, string | boolean>) {
	if (!id) throw new Error("Guardrail id is required");
	const body = await request(`/guardrails/${encodeURIComponent(id)}/keys`);
	if (flagBool(flags, "json")) return printJson(body);
	printTable(body.data ?? [], [
		{ header: "KEY", value: (assignment) => assignment.name ?? assignment.prefix, shrink: true },
		{ header: "KEY ID", value: (assignment) => assignment.key_id },
	]);
}

async function addGuardrailKeys(id: string | undefined, flags: Record<string, string | boolean>) {
	if (!id) throw new Error("Guardrail id is required");
	const keyIds = (flagString(flags, "key-ids") ?? "")
		.split(",")
		.map((value) => value.trim())
		.filter(Boolean);
	if (!keyIds.length) throw new Error("--key-ids is required");
	const body = await request(`/guardrails/${encodeURIComponent(id)}/keys/add`, {
		method: "POST",
		body: { key_ids: keyIds },
	});
	if (flagBool(flags, "json")) return printJson(body);
	writeServerText(`Added ${body.added_count ?? keyIds.length} key assignment(s).\n`);
}

async function removeGuardrailKeys(id: string | undefined, flags: Record<string, string | boolean>) {
	if (!id) throw new Error("Guardrail id is required");
	const keyIds = (flagString(flags, "key-ids") ?? "")
		.split(",")
		.map((value) => value.trim())
		.filter(Boolean);
	if (!keyIds.length) throw new Error("--key-ids is required");
	const body = await request(`/guardrails/${encodeURIComponent(id)}/keys/remove`, {
		method: "POST",
		body: { key_ids: keyIds },
	});
	if (flagBool(flags, "json")) return printJson(body);
	writeServerText(`Removed ${body.removed_count ?? 0} key assignment(s).\n`);
}

async function listGuardrailMembers(id: string | undefined, flags: Record<string, string | boolean>) {
	if (!id) throw new Error("Guardrail id is required");
	const body = await request(`/guardrails/${encodeURIComponent(id)}/members`);
	if (flagBool(flags, "json")) return printJson(body);
	printTable(body.data ?? [], [
		{ header: "NAME", value: (assignment) => assignment.display_name, shrink: true },
		{ header: "ROLE", value: (assignment) => assignment.role ?? "member" },
		{ header: "USER ID", value: (assignment) => assignment.user_id },
	]);
}

async function addGuardrailMembers(id: string | undefined, flags: Record<string, string | boolean>) {
	if (!id) throw new Error("Guardrail id is required");
	const userIds = parseCsvFlag(flags, "user-ids");
	if (!userIds.length) throw new Error("--user-ids is required");
	const body = await request(`/guardrails/${encodeURIComponent(id)}/members/add`, {
		method: "POST",
		body: { user_ids: userIds },
	});
	if (flagBool(flags, "json")) return printJson(body);
	writeServerText(`Added ${body.added_count ?? userIds.length} member assignment(s).\n`);
}

async function removeGuardrailMembers(id: string | undefined, flags: Record<string, string | boolean>) {
	if (!id) throw new Error("Guardrail id is required");
	const userIds = parseCsvFlag(flags, "user-ids");
	if (!userIds.length) throw new Error("--user-ids is required");
	const body = await request(`/guardrails/${encodeURIComponent(id)}/members/remove`, {
		method: "POST",
		body: { user_ids: userIds },
	});
	if (flagBool(flags, "json")) return printJson(body);
	writeServerText(`Removed ${body.removed_count ?? 0} member assignment(s).\n`);
}

function buildOauthClientPayload(flags: Record<string, string | boolean>) {
	const redirectUris = [
		...parseCsvFlag(flags, "redirect-uris"),
		...parseCsvFlag(flags, "redirect-uri"),
	];
	const uniqueRedirectUris = Array.from(new Set(redirectUris));
	const scopes = parseCsvFlag(flags, "scopes");
	return compact({
		name: flagString(flags, "name"),
		client_type: flagString(flags, "client-type"),
		allowed_scopes: scopes.length ? scopes : undefined,
		description: flagString(flags, "description"),
		homepage_url: flagString(flags, "homepage-url"),
		logo_url: flagString(flags, "logo-url"),
		privacy_policy_url: flagString(flags, "privacy-policy-url"),
		terms_of_service_url: flagString(flags, "terms-of-service-url"),
		redirect_uris: uniqueRedirectUris.length ? uniqueRedirectUris : undefined,
	});
}

async function listOauthClients(flags: Record<string, string | boolean>) {
	const body = await request("/oauth-clients");
	if (flagBool(flags, "json")) return printJson(body);
	printTable(body.data ?? [], [
		{ header: "NAME", value: (client) => client.name, shrink: true },
		{ header: "CLIENT ID", value: (client) => client.client_id },
	]);
}

async function createOauthClient(flags: Record<string, string | boolean>) {
	const payload = buildOauthClientPayload(flags);
	if (!payload.name) throw new Error("--name is required");
	if (!Array.isArray(payload.redirect_uris) || payload.redirect_uris.length === 0) {
		throw new Error("--redirect-uri or --redirect-uris is required");
	}
	const body = await request("/oauth-clients", { method: "POST", body: payload });
	if (flagBool(flags, "json")) return printJson(body);
	writeServerText(`Created OAuth client: ${body.name ?? payload.name}\nClient ID: ${body.client_id}\n`);
	process.stdout.write(renderOneTimeClientSecret(body.client_secret, flagBool(flags, "show-secret")));
}

async function getOauthClient(id: string | undefined, flags: Record<string, string | boolean>) {
	if (!id) throw new Error("OAuth client id is required");
	const body = await request(`/oauth-clients/${encodeURIComponent(id)}`);
	if (flagBool(flags, "json")) return printJson(body);
	writeServerText(`${body.name ?? body.client_id}\nClient ID: ${body.client_id}\nRedirect URIs: ${(body.redirect_uris ?? []).join(", ")}\n`);
}

async function updateOauthClient(id: string | undefined, flags: Record<string, string | boolean>) {
	if (!id) throw new Error("OAuth client id is required");
	const payload = buildOauthClientPayload(flags);
	if (Object.keys(payload).length === 0) throw new Error("Provide at least one field to update");
	const body = await request(`/oauth-clients/${encodeURIComponent(id)}`, { method: "PATCH", body: payload });
	if (flagBool(flags, "json")) return printJson(body);
	writeServerText(`Updated OAuth client: ${body.name ?? body.client_id}\n`);
}

async function deleteOauthClient(id: string | undefined, flags: Record<string, string | boolean>) {
	if (!id) throw new Error("OAuth client id is required");
	const body = await request(`/oauth-clients/${encodeURIComponent(id)}`, { method: "DELETE" });
	if (flagBool(flags, "json")) return printJson(body);
	writeServerText(`${body.message ?? "Deleted OAuth client."}\n`);
}

async function regenerateOauthClientSecret(id: string | undefined, flags: Record<string, string | boolean>) {
	if (!id) throw new Error("OAuth client id is required");
	const body = await request(`/oauth-clients/${encodeURIComponent(id)}/regenerate-secret`, { method: "POST" });
	if (flagBool(flags, "json")) return printJson(body);
	writeServerText(`Regenerated secret for ${body.client_id}\n`);
	process.stdout.write(renderOneTimeClientSecret(body.client_secret, flagBool(flags, "show-secret")));
}

async function listManagementKeys(flags: Record<string, string | boolean>) {
	const body = await request(appendQuery("/management-keys", { limit: flagString(flags, "limit"), offset: flagString(flags, "offset") }));
	if (flagBool(flags, "json")) return printJson(body);
	printTable(body.data ?? [], [
		{ header: "STATUS", value: (key) => key.status ?? "unknown" },
		{ header: "NAME", value: (key) => key.name, shrink: true },
		{ header: "PREFIX", value: (key) => key.prefix },
		{ header: "ID", value: (key) => key.id },
	]);
}

async function createManagementKey(flags: Record<string, string | boolean>) {
	const name = flagString(flags, "name");
	if (!name) throw new Error("`--name` is required");
	const body = await request("/management-keys", {
		method: "POST",
		body: compact({
			name,
			template: flagString(flags, "template"),
			scopes: flagString(flags, "scopes")?.split(",").map((scope) => scope.trim()).filter(Boolean),
			expires_at: flagString(flags, "expires-at"),
			paused: flagBool(flags, "paused") || undefined,
		}),
	});
	if (flagBool(flags, "json")) return printJson(body);
	writeServerText(`Created management key: ${body.data.name ?? name}\nID: ${body.data.id}\nPrefix: ${body.data.prefix ?? "unknown"}\n`);
	if (flagBool(flags, "show-secret")) writeServerText(`Key: ${body.data.key}\n`);
	else process.stdout.write("Secret hidden. Re-run with --json or --show-secret if an agent needs to capture it.\n");
}

async function getManagementKey(id: string | undefined, flags: Record<string, string | boolean>) {
	if (!id) throw new Error("Management key id is required");
	const body = await request(`/management-keys/${encodeURIComponent(id)}`);
	if (flagBool(flags, "json")) return printJson(body);
	writeServerText(`${body.data.name ?? body.data.id}\nStatus: ${body.data.status}\nID: ${body.data.id}\nPrefix: ${body.data.prefix ?? "unknown"}\n`);
}

async function updateManagementKey(id: string | undefined, flags: Record<string, string | boolean>) {
	if (!id) throw new Error("Management key id is required");
	const payload: Record<string, unknown> = {};
	if (flagString(flags, "name")) payload.name = flagString(flags, "name");
	if (flagString(flags, "template")) payload.template = flagString(flags, "template");
	if (flags.paused !== undefined) payload.paused = flagBool(flags, "paused");
	if (flagString(flags, "expires-at")) payload.expires_at = flagString(flags, "expires-at");
	Object.assign(payload, parseJsonFlag(flags, "body-json"));
	if (Object.keys(payload).length === 0) throw new Error("Provide a supported flag or --body-json");
	const body = await request(`/management-keys/${encodeURIComponent(id)}`, { method: "PATCH", body: payload });
	if (flagBool(flags, "json")) return printJson(body);
	writeServerText(`Updated management key: ${body.data.name ?? body.data.id}\n`);
}

async function deleteManagementKey(id: string | undefined, flags: Record<string, string | boolean>) {
	if (!id) throw new Error("Management key id is required");
	const body = await request(`/management-keys/${encodeURIComponent(id)}`, { method: "DELETE" });
	if (flagBool(flags, "json")) return printJson(body);
	process.stdout.write("Deleted management key.\n");
}

export function buildModelsListPath(flags: Record<string, string | boolean>): string {
	const mine = flagBool(flags, "mine");
	return appendQuery(mine ? "/models/me" : "/models", {
		limit: flagString(flags, "limit"),
		offset: flagString(flags, "offset"),
		availability: flagBool(flags, "all") ? "all" : undefined,
	});
}

async function listModels(flags: Record<string, string | boolean>) {
	const body = await request(buildModelsListPath(flags));
	if (flagBool(flags, "json")) return printJson(body);
	process.stdout.write(renderModelTable(body.models ?? []));
}

function isPrivateModel(model: any): boolean {
	const offers = Array.isArray(model.offers) ? model.offers : [];
	return offers.length > 0 && offers.every((offer: any) => offer?.provider?.id === "private-model");
}

export function renderModelTable(models: any[], options: { maxWidth?: number; color?: boolean } = {}): string {
	const modalities = (list: unknown) => Array.isArray(list) && list.length ? list.join(", ") : "-";
	const columns: TableColumn<any>[] = [
		// Private workspace models have no public catalogue page.
		{ header: "MODEL", value: (model) => model.id, shrink: true, link: (model) => isPrivateModel(model) ? undefined : modelPageUrl(model.id) },
		{ header: "NAME", value: (model) => model.name, shrink: true },
		{ header: "STATUS", value: (model) => model.availability?.status ?? model.lifecycle?.status },
		{ header: "PROVIDERS", value: (model) => model.availability?.active_provider_count ?? 0, align: "right" },
		{ header: "INPUT", value: (model) => modalities(model.modalities?.input), shrink: true },
		{ header: "OUTPUT", value: (model) => modalities(model.modalities?.output), shrink: true },
	];
	// Only show context when the API returned it for at least one model.
	if (models.some((model) => model.limits?.input_tokens)) {
		columns.push({ header: "CONTEXT", value: (model) => model.limits?.input_tokens ? formatCount(model.limits.input_tokens) : "-", align: "right" });
	}
	return renderTable(models, columns, options);
}

function terminalValue(value: unknown, fallback = "unknown"): string {
	return sanitizeTerminalText(String(value ?? fallback));
}

export function renderModelListItem(model: any): string {
	const status = model.availability?.status ?? "unknown";
	const providers = model.availability?.active_provider_count ?? 0;
	return `${terminalValue(model.id)} ${terminalValue(model.name)} ${terminalValue(status)} ${terminalValue(providers)} active provider${providers === 1 ? "" : "s"}`;
}

export function renderModelDetails(model: any): string {
	const input = Array.isArray(model.modalities?.input) && model.modalities.input.length
		? model.modalities.input.map((value: unknown) => terminalValue(value)).join(", ")
		: "unknown";
	const output = Array.isArray(model.modalities?.output) && model.modalities.output.length
		? model.modalities.output.map((value: unknown) => terminalValue(value)).join(", ")
		: "unknown";
	return `${terminalValue(model.id)}\n${terminalValue(model.name)}\nOrganization: ${terminalValue(model.organization?.name)}\nStatus: ${terminalValue(model.availability?.status)}\nModalities: ${input} -> ${output}\nToken limits: ${terminalValue(model.limits?.input_tokens)} input, ${terminalValue(model.limits?.output_tokens)} output\nActive providers: ${terminalValue(model.availability?.active_provider_count, "0")}\n`;
}

async function listProviders(flags: Record<string, string | boolean>) {
	const body = await request(appendQuery("/providers", { limit: flagString(flags, "limit"), offset: flagString(flags, "offset") }));
	if (flagBool(flags, "json")) return printJson(body);
	printTable(body.providers ?? [], [
		{ header: "PROVIDER", value: (provider) => provider.api_provider_id, link: (provider) => providerPageUrl(provider.api_provider_id) },
		{ header: "NAME", value: (provider) => provider.api_provider_name, shrink: true },
	]);
}

async function getModel(id: string | undefined, flags: Record<string, string | boolean>) {
	if (!id) throw new Error("Model id is required");
	const body = await request(appendQuery("/models", { id, limit: 1 }));
	const model = (body.models ?? [])[0];
	if (!model) throw new Error(`Model not found: ${id}`);
	if (flagBool(flags, "json")) return printJson(model);
	process.stdout.write(renderModelDetails(model));
}

export function isCommandGroup(command: string): boolean {
	return Object.keys(HELP_ENTRIES).some((key) => key.startsWith(`${command} `));
}

export function unknownCommandMessage(command: string[]): string {
	const rendered = command.join(" ");
	const group = command[0] && isCommandGroup(command[0]) ? command[0] : null;
	const helpCommand = group ? `phaseo ${group} --help` : "phaseo --help";
	return `Unknown command: ${rendered}\nRun \`${helpCommand}\` for available commands.`;
}

async function listOrganisations(flags: Record<string, string | boolean>) {
	const body = await request(appendQuery("/organisations", {
		limit: flagString(flags, "limit"),
		offset: flagString(flags, "offset"),
	}));
	if (flagBool(flags, "json")) return printJson(body);
	printTable(body.organisations ?? [], [
		{ header: "ORGANISATION", value: (organisation) => organisation.organisation_id },
		{ header: "NAME", value: (organisation) => organisation.name, shrink: true },
	]);
}

async function listEndpoints(flags: Record<string, string | boolean>) {
	const body = await request("/endpoints");
	if (flagBool(flags, "json")) return printJson(body);
	printList(body.endpoints ?? [], (endpoint) => String(endpoint));
}

function pricingFilters(flags: Record<string, string | boolean>, model?: string) {
	return { model: model ?? flagString(flags, "model"), provider: flagString(flags, "provider"), endpoint: flagString(flags, "endpoint"), tier: flagString(flags, "tier"), preferExactModel: model !== undefined };
}

function applyLimit<T>(items: T[], flags: Record<string, string | boolean>): T[] {
	const limit = flagNumber(flags, "limit");
	return limit && limit > 0 ? items.slice(0, limit) : items;
}

const PRICE_TIERS_NOTE = '\n"from" prices change with prompt size or time of day. Run `phaseo pricing get <model>` to see every price.\n';

async function pricingModels(flags: Record<string, string | boolean>) {
	const body = await request("/pricing/models");
	const routes = applyLimit(filterPricingRoutes(body.models ?? [], pricingFilters(flags)), flags);
	if (flagBool(flags, "json")) return printJson({ ...body, models: routes });
	if (flagBool(flags, "details")) {
		process.stdout.write(renderPricingDetails(routes));
		return;
	}
	const table = renderPricingTable(routes);
	// Cells are sanitised in renderTable; writing directly keeps the hyperlink escape codes.
	process.stdout.write(table);
	if (table.includes(" from $")) process.stdout.write(PRICE_TIERS_NOTE);
}

async function pricingGet(model: string | undefined, flags: Record<string, string | boolean>) {
	if (!model) throw new Error("Usage: phaseo pricing get <model> [--provider <id>] [--endpoint <id>] [--tier <tier>] [--json]");
	const body = await request("/pricing/models");
	const routes = filterPricingRoutes(body.models ?? [], pricingFilters(flags, model));
	if (flagBool(flags, "json")) return printJson({ ...body, models: routes });
	if (!routes.length) throw new Error(`No prices found for ${model}. Search with: phaseo pricing models --model <text>`);
	process.stdout.write(renderPricingDetails(routes));
}

async function pricingCalculate(flags: Record<string, string | boolean>) {
	const provider = flagString(flags, "provider");
	const model = flagString(flags, "model");
	const endpoint = flagString(flags, "endpoint");
	if (!provider || !model || !endpoint) throw new Error("--provider, --model, and --endpoint are required");
	const body = await request("/pricing/calculate", {
		method: "POST",
		body: {
			provider,
			model,
			endpoint,
			usage: parseJsonFlag(flags, "usage-json"),
		},
	});
	return printJson(body);
}

async function creditsGet(flags: Record<string, string | boolean>) {
	const body = await request(appendQuery("/credits", { workspace_id: flagString(flags, "workspace") }));
	if (flagBool(flags, "json")) return printJson(body);
	writeServerText(`Available: ${formatUsd(Number(body.credits?.available_nanos ?? 0) / 1e9)}\nReserved: ${formatUsd(Number(body.credits?.reserved_nanos ?? 0) / 1e9)}\nRequests (30 days): ${formatCount(body.credits?.thirty_day_requests ?? 0)}\n`);
}

const TOPUP_POLL_INTERVAL_MS = 5_000;
// Requests expire after 30 minutes; a confirmed card payment can take a little longer.
const TOPUP_WAIT_GRACE_MS = 5 * 60_000;

export function parseTopupAmountFlag(raw: string | undefined): number {
	if (!raw) throw new Error("--amount <usd> is required, for example --amount 20");
	const amount = Number(raw.replace(/^\$/, ""));
	if (!Number.isFinite(amount) || amount <= 0) throw new Error("--amount must be a positive number of US dollars, for example 20 or 12.50");
	return amount;
}

export function renderTopup(topup: any): string {
	const lines = [
		`Top-up ${terminalValue(topup?.id)}: ${formatUsd(topup?.amount_usd)} (${terminalValue(topup?.status)}${topup?.reason ? `, ${terminalValue(topup.reason)}` : ""})`,
	];
	if (topup?.payment_method?.last4) lines.push(`Card: ${terminalValue(topup.payment_method.brand, "card")} ending ${terminalValue(topup.payment_method.last4)}`);
	if (topup?.checkout_url) lines.push(`Checkout: ${terminalValue(topup.checkout_url)}`);
	if (topup?.message) lines.push(terminalValue(topup.message, ""));
	if (topup?.status === "pending" && topup?.expires_at) lines.push(`Expires: ${terminalValue(topup.expires_at)}`);
	return `${lines.join("\n")}\n`;
}

async function shouldOpenCheckout(flags: Record<string, string | boolean>, json: boolean): Promise<boolean> {
	if (flagBool(flags, "open")) return true;
	if (json || !input.isTTY || !output.isTTY) return false;
	const prompt = createInterface({ input, output });
	try {
		const answer = (await prompt.question("Open the checkout link in your browser? [Y/n] ")).trim().toLowerCase();
		return answer === "" || answer === "y" || answer === "yes";
	} finally {
		prompt.close();
	}
}

/** Polls a top-up until it is final (paid, declined, expired or failed) or the wait runs out. */
export async function waitForTopup(
	id: string,
	initial: any,
	options: { fetchTopup: (id: string) => Promise<any>; intervalMs?: number; now?: () => number; sleepFn?: (ms: number) => Promise<unknown>; onUpdate?: (topup: any) => void },
): Promise<{ topup: any; timedOut: boolean }> {
	const now = options.now ?? Date.now;
	const pause = options.sleepFn ?? sleep;
	const expiresAt = Date.parse(String(initial?.expires_at ?? ""));
	const deadline = (Number.isFinite(expiresAt) ? Math.max(expiresAt, now()) : now() + 30 * 60_000) + TOPUP_WAIT_GRACE_MS;
	let topup = initial;
	while (!topup?.final) {
		if (now() >= deadline) return { topup, timedOut: true };
		await pause(options.intervalMs ?? TOPUP_POLL_INTERVAL_MS);
		const next = await options.fetchTopup(id);
		if (next?.status !== topup?.status) options.onUpdate?.(next);
		topup = next;
	}
	return { topup, timedOut: false };
}

/**
 * Whether credits add should poll. Not when asked not to, when the top-up is already final, or
 * under --json when a person must open checkout_url first: an agent then gets the pending
 * top-up (with the link) at once instead of a silent wait.
 */
export function shouldWaitForTopup(created: any, options: { json: boolean; noWait: boolean }): boolean {
	if (options.noWait || created?.final) return false;
	if (options.json && created?.next_action === "open_checkout_url") return false;
	return true;
}

async function creditsAdd(flags: Record<string, string | boolean>) {
	const json = flagBool(flags, "json");
	const amount = parseTopupAmountFlag(flagString(flags, "amount"));
	const body = await request("/credits/topups", {
		method: "POST",
		body: compact({
			amount_usd: amount,
			workspace_id: flagString(flags, "workspace"),
			idempotency_key: flagString(flags, "idempotency-key"),
		}),
	});
	const created = body.topup;
	const ui = terminalUi();
	if (!json) {
		process.stdout.write(renderTopup(created));
		if (created?.next_action === "await_email_confirmation") {
			process.stderr.write(`${ui.info(`Awaiting confirmation: emailed ${created.confirmation_recipients ?? "the"} workspace owner(s) and admin(s).`)}\n`);
		}
	}
	if (created?.checkout_url && !isTrustedBrowserUrl(created.checkout_url)) {
		if (!json) process.stderr.write(`${ui.warning("Not opening the checkout link because it is not an https://phaseo.app link. Check it before opening it yourself.")}\n`);
	} else if (created?.checkout_url && await shouldOpenCheckout(flags, json) && !openUrl(created.checkout_url) && !json) {
		process.stderr.write(`${ui.warning("Could not open a browser. Open the checkout link above.")}\n`);
	}
	if (!shouldWaitForTopup(created, { json, noWait: flagBool(flags, "no-wait") })) {
		if (json) printJson(body);
		if (created?.final && created?.status !== "paid") process.exitCode = 1;
		return;
	}

	if (!json) process.stderr.write(`${ui.progress("Waiting for the top-up (Ctrl+C stops waiting; the request stays open).")}\n`);
	const { topup, timedOut } = await waitForTopup(String(created.id), created, {
		fetchTopup: async (id) => (await request(`/credits/topups/${encodeURIComponent(id)}`)).topup,
		onUpdate: json ? undefined : (next) => process.stderr.write(`${ui.info(`Status: ${terminalValue(next?.status)}`)}\n`),
	});
	if (json) {
		printJson({ ok: topup?.status === "paid", timed_out: timedOut, topup });
	} else if (timedOut) {
		writeServerText(`Still ${terminalValue(topup?.status)}. Check later with: phaseo credits topups get ${terminalValue(topup?.id)}\n`);
	} else {
		process.stdout.write(renderTopup(topup));
	}
	if (timedOut || topup?.status !== "paid") process.exitCode = 1;
}

async function creditsTopupGet(id: string | undefined, flags: Record<string, string | boolean>) {
	if (!id) throw new Error("Usage: phaseo credits topups get <id> [--json]");
	const body = await request(`/credits/topups/${encodeURIComponent(id)}`);
	if (flagBool(flags, "json")) return printJson(body);
	process.stdout.write(renderTopup(body.topup));
}

async function activityList(flags: Record<string, string | boolean>) {
	const body = await request(appendQuery("/activity", {
		workspace_id: flagString(flags, "workspace"),
		days: flagString(flags, "days"),
		limit: flagString(flags, "limit"),
		offset: flagString(flags, "offset"),
	}));
	if (flagBool(flags, "json")) return printJson(body);
	printTable(body.activity ?? [], [
		{ header: "TIME (UTC)", value: (item) => formatTimestamp(item.timestamp) },
		{ header: "MODEL", value: (item) => item.model, shrink: true, link: (item) => modelPageUrl(item.model) },
		{ header: "PROVIDER", value: (item) => item.provider, shrink: true, link: (item) => providerPageUrl(item.provider) },
		{ header: "ENDPOINT", value: (item) => item.endpoint },
		{ header: "COST", value: (item) => formatUsd(Number(item.cost_cents ?? 0) / 100), align: "right" },
		{ header: "LATENCY", value: (item) => formatLatency(item.latency_ms), align: "right" },
		{ header: "REQUEST ID", value: (item) => item.request_id, link: (item) => requestPageUrl(item.request_id, flagString(flags, "workspace")) },
	]);
}

export function buildLogsListPath(flags: Record<string, string | boolean>): string {
	return appendQuery("/logs", {
		workspace_id: flagString(flags, "workspace"),
		since: flagString(flags, "since"),
		from: flagString(flags, "from"),
		to: flagString(flags, "to"),
		status: flagString(flags, "status"),
		provider: flagString(flags, "provider"),
		model: flagString(flags, "model"),
		endpoint: flagString(flags, "endpoint"),
		request_id: flagString(flags, "request-id"),
		key_id: flagString(flags, "key-id"),
		session_id: flagString(flags, "session-id"),
		error_code: flagString(flags, "error-code"),
		limit: flagString(flags, "limit"),
		offset: flagString(flags, "offset"),
	});
}

async function logsList(flags: Record<string, string | boolean>) {
	const body = await request(buildLogsListPath(flags));
	if (flagBool(flags, "json")) return printJson(body);
	printTable(body.data ?? [], [
		{ header: "TIME (UTC)", value: (item) => formatTimestamp(item.created_at) },
		{ header: "STATUS", value: (item) => item.status_code ?? (item.success ? "success" : "error"), align: "right" },
		{ header: "MODEL", value: (item) => item.model_id, shrink: true, link: (item) => modelPageUrl(item.model_id) },
		{ header: "PROVIDER", value: (item) => item.provider, shrink: true, link: (item) => providerPageUrl(item.provider) },
		{ header: "ENDPOINT", value: (item) => item.endpoint },
		{ header: "LATENCY", value: (item) => formatLatency(item.latency_ms), align: "right" },
		{ header: "COST", value: (item) => item.cost_nanos === null || item.cost_nanos === undefined ? "-" : formatUsd(Number(item.cost_nanos) / 1e9), align: "right" },
		{ header: "ERROR", value: (item) => item.error_code, shrink: true },
		{ header: "REQUEST ID", value: (item) => item.request_id, link: (item) => requestPageUrl(item.request_id, flagString(flags, "workspace")) },
	]);
}

async function logsGet(id: string | undefined, flags: Record<string, string | boolean>) {
	if (!id) throw new Error("Request id is required");
	const body = await request(appendQuery(`/logs/${encodeURIComponent(id)}`, {
		workspace_id: flagString(flags, "workspace"),
	}));
	if (flagBool(flags, "json")) return printJson(body);
	const item = body.data ?? {};
	const errorMessage = item.error_message ? ` - ${sanitizeTerminalText(String(item.error_message))}` : "";
	writeServerText(`${item.request_id ?? id}\nStatus: ${item.status_code ?? (item.success ? "success" : "error")}\nModel: ${item.model_id ?? "unknown"}\nProvider: ${item.provider ?? "unknown"}\nEndpoint: ${item.endpoint ?? "unknown"}\nLatency: ${item.latency_ms ?? 0}ms\nError: ${item.error_code ?? "none"}${errorMessage}\nDashboard: ${requestPageUrl(item.request_id ?? id, flagString(flags, "workspace"))}\n`);
}

async function analyticsGet(flags: Record<string, string | boolean>) {
	const body = await request(appendQuery("/analytics", {
		workspace_id: flagString(flags, "workspace"),
		date: flagString(flags, "date"),
		limit: flagString(flags, "limit"),
		offset: flagString(flags, "offset"),
	}));
	if (flagBool(flags, "json")) return printJson(body);
	printTable(body.data ?? [], [
		{ header: "DATE", value: (item) => item.date },
		{ header: "MODEL", value: (item) => item.model_permaslug ?? item.model, shrink: true, link: (item) => modelPageUrl(item.model_permaslug ?? item.model) },
		{ header: "PROVIDER", value: (item) => item.provider_name, shrink: true },
		{ header: "REQUESTS", value: (item) => formatCount(item.requests), align: "right" },
		{ header: "INPUT TOKENS", value: (item) => formatCount(item.prompt_tokens), align: "right" },
		{ header: "OUTPUT TOKENS", value: (item) => formatCount(item.completion_tokens), align: "right" },
		{ header: "COST", value: (item) => formatUsd(item.usage), align: "right" },
	]);
}

async function generationGet(flags: Record<string, string | boolean>) {
	const id = flagString(flags, "id");
	if (!id) throw new Error("--id is required");
	const body = await request(appendQuery("/generations", { id }));
	if (flagBool(flags, "json")) return printJson(body);
	writeServerText(`${body.request_id ?? id}\nModel: ${body.model_id ?? body.model ?? "unknown"}\nProvider: ${body.provider ?? "unknown"}\nCost: ${formatMoneyFromNanos(body.cost_nanos)}\nReplay supported: ${Boolean(body.replay_supported)}\n`);
}

async function listWebhooks(flags: Record<string, string | boolean>) {
	const body = await request(appendQuery("/webhook-endpoints", {
		limit: flagString(flags, "limit"),
		offset: flagString(flags, "offset"),
		include_deleted: flagBool(flags, "include-deleted") || undefined,
	}));
	if (flagBool(flags, "json")) return printJson(body);
	printTable(body.data ?? [], [
		{ header: "STATUS", value: (endpoint) => endpoint.status ?? "unknown" },
		{ header: "NAME", value: (endpoint) => endpoint.name, shrink: true },
		{ header: "URL", value: (endpoint) => endpoint.url, shrink: true },
		{ header: "ID", value: (endpoint) => endpoint.id },
	]);
}

function renderWebhookSecret(secret: unknown, showSecret: boolean): string {
	if (typeof secret !== "string" || !secret) return "";
	return showSecret
		? `Signing secret: ${secret}\n`
		: "Signing secret hidden. Re-run with --json or --show-secret to capture it once.\n";
}

async function createWebhook(flags: Record<string, string | boolean>) {
	const url = flagString(flags, "url");
	if (!url) throw new Error("--url is required");
	const body = await request("/webhook-endpoints", {
		method: "POST",
		body: compact({
			name: flagString(flags, "name"),
			url,
			events: flagString(flags, "events") ? parseCsvFlag(flags, "events") : undefined,
		}),
	});
	if (flagBool(flags, "json")) return printJson(body);
	writeServerText(`Created webhook endpoint: ${body.name ?? body.id}\nID: ${body.id}\n`);
	process.stdout.write(renderWebhookSecret(body.signing_secret, flagBool(flags, "show-secret")));
}

async function getWebhook(id: string | undefined, flags: Record<string, string | boolean>) {
	if (!id) throw new Error("Webhook endpoint id is required");
	const body = await request(`/webhook-endpoints/${encodeURIComponent(id)}`);
	if (flagBool(flags, "json")) return printJson(body);
	writeServerText(`${body.name ?? body.id}\nStatus: ${body.status ?? "unknown"}\nURL: ${body.url ?? "unknown"}\nID: ${body.id}\n`);
}

async function updateWebhook(id: string | undefined, flags: Record<string, string | boolean>) {
	if (!id) throw new Error("Webhook endpoint id is required");
	const payload = compact({
		name: flagString(flags, "name"),
		url: flagString(flags, "url"),
		events: flagString(flags, "events") ? parseCsvFlag(flags, "events") : undefined,
		status: flagString(flags, "status"),
	});
	if (Object.keys(payload).length === 0) throw new Error("Provide --name, --url, --events, or --status");
	const body = await request(`/webhook-endpoints/${encodeURIComponent(id)}`, { method: "PATCH", body: payload });
	if (flagBool(flags, "json")) return printJson(body);
	writeServerText(`Updated webhook endpoint: ${body.name ?? body.id}\n`);
}

async function rotateWebhookSecret(id: string | undefined, flags: Record<string, string | boolean>) {
	if (!id) throw new Error("Webhook endpoint id is required");
	const body = await request(`/webhook-endpoints/${encodeURIComponent(id)}/rotate-secret`, { method: "POST", body: {} });
	if (flagBool(flags, "json")) return printJson(body);
	writeServerText(`Rotated webhook signing secret: ${body.name ?? body.id}\n`);
	process.stdout.write(renderWebhookSecret(body.signing_secret, flagBool(flags, "show-secret")));
}

async function deleteWebhook(id: string | undefined, flags: Record<string, string | boolean>) {
	if (!id) throw new Error("Webhook endpoint id is required");
	const body = await request(`/webhook-endpoints/${encodeURIComponent(id)}`, { method: "DELETE" });
	if (flagBool(flags, "json")) return printJson(body);
	process.stdout.write("Deleted webhook endpoint.\n");
}

async function rawApi(method: HttpMethod, path: string | undefined, flags: Record<string, string | boolean>) {
	if (!path) throw new Error("API path is required");
	const normalizedPath = path.startsWith("/v1/") ? path.slice(3) : path;
	const body = method === "GET" || method === "DELETE" ? undefined : parseJsonFlag(flags, "body-json");
	const response = await request(normalizedPath, { method, body });
	printJson(response);
}

async function serveMcp(flags: Record<string, string | boolean>) {
	const manage = flagBool(flags, "manage");
	const session = await getSessionAccessToken().catch(() => null);
	if (!session) throw new Error("Not logged in. Run `phaseo login` first, then restart your agent.");
	// The MCP accepts tokens for its canonical address only; a custom API is for development.
	const mcpUrl = flagString(flags, "mcp-url") ?? PHASEO_MCP_URL;
	if (mcpUrl !== PHASEO_MCP_URL && !isCustomApiRoot(session.apiUrl)) {
		throw new Error("--mcp-url is only for development against a custom --api-url login");
	}
	const scopes = mcpScopes(manage);
	const tokens = createMcpTokenSource(async () => {
		const current = await getSessionAccessToken();
		return exchangeCliTokenForMcp({
			tokenUrl: oauthUrl(current.apiUrl, "/token"),
			subjectToken: current.accessToken,
			resource: mcpUrl,
			scopes,
		});
	});
	// Fail before the agent's first message when the login can't reach the MCP at all.
	await tokens.get();
	process.stderr.write(`Phaseo MCP ready (${manage ? "read and account management" : "read-only"}) via ${mcpUrl}\n`);
	await runMcpBridge({
		endpoint: mcpEndpoint(mcpUrl, manage),
		tokens,
		input: process.stdin,
		output: process.stdout,
		log: (line) => process.stderr.write(`${sanitizeTerminalText(line)}\n`),
	});
}

async function main() {
	const parsed = parseArgs(process.argv.slice(2));
	const json = flagBool(parsed.flags, "json");
	try {
		const [first, second, third, fourth] = parsed.command;
		if (flagBool(parsed.flags, "version")) {
			await printVersion(parsed.flags);
			return;
		}
		if (!first) {
			printHelp();
			return;
		}
		if (first === "help") {
			printHelp(parsed.command.slice(1));
			return;
		}
		if (flagBool(parsed.flags, "help")) {
			printHelp(parsed.command);
			return;
		}
		if (first === "version" || first.toLowerCase() === "v") {
			await printVersion(parsed.flags);
			return;
		}
		if (first === "update") {
			if (second) throw new Error(unknownCommandMessage(parsed.command));
			await updateCli(parsed.flags);
			return;
		}
		if (first === "doctor") {
			if (second) throw new Error(unknownCommandMessage(parsed.command));
			await doctor(parsed.flags);
			return;
		}
		if (first === "mcp") {
			// Stdout belongs to the MCP client: no update notice, and errors go to stderr only.
			if (second) throw new Error(unknownCommandMessage(parsed.command));
			await serveMcp(parsed.flags);
			return;
		}
		if (parsed.command.length === 1 && isCommandGroup(first)) {
			printHelp(parsed.command);
			return;
		}

		let action: Promise<unknown> | null = null;
		if (first === "login") action = login(parsed.flags);
		else if (first === "logout") action = logout(parsed.flags);
		else if (first === "whoami") action = whoami(parsed.flags);
		else if (first === "keys" && second === "current") action = currentKey(parsed.flags);
		else if (first === "keys" && second === "list") action = listKeys(parsed.flags);
		else if (first === "keys" && second === "create") action = createKey(parsed.flags);
		else if (first === "keys" && second === "get") action = getKey(third, parsed.flags);
		else if (first === "keys" && second === "update") action = updateKey(third, parsed.flags);
		else if (first === "keys" && second === "delete") action = deleteKey(third, parsed.flags);
		else if (first === "workspaces" && second === "list") action = listWorkspaces(parsed.flags);
		else if (first === "workspaces" && second === "create") action = createWorkspace(parsed.flags);
		else if (first === "workspaces" && second === "get") action = getWorkspace(third, parsed.flags);
		else if (first === "workspaces" && second === "update") action = updateWorkspace(third, parsed.flags);
		else if (first === "workspaces" && second === "delete") action = deleteWorkspace(third, parsed.flags);
		else if (first === "workspaces" && second === "members") action = listWorkspaceMembers(third, parsed.flags);
		else if (first === "workspaces" && second === "add-members") action = addWorkspaceMembers(third, parsed.flags);
		else if (first === "workspaces" && second === "remove-members") action = removeWorkspaceMembers(third, parsed.flags);
		else if (first === "presets" && second === "list") action = listPresets(parsed.flags);
		else if (first === "presets" && second === "create") action = createPreset(parsed.flags);
		else if (first === "presets" && second === "get") action = getPreset(third, parsed.flags);
		else if (first === "presets" && second === "update") action = updatePreset(third, parsed.flags);
		else if (first === "presets" && second === "delete") action = deletePreset(third, parsed.flags);
		else if (first === "settings" && second === "get") action = settingsGet(parsed.flags);
		else if (first === "settings" && second === "update") action = settingsUpdate(parsed.flags);
		else if (first === "data-contribution" && second === "get") action = dataContributionGet(parsed.flags);
		else if (first === "data-contribution" && second === "enable") action = dataContributionConsent(true, parsed.flags);
		else if (first === "data-contribution" && second === "disable") action = dataContributionConsent(false, parsed.flags);
		else if (first === "data-contribution" && second === "classifiers" && third === "create") action = createDataClassifier(parsed.flags);
		else if (first === "data-contribution" && second === "classifiers" && third === "update") action = updateDataClassifier(fourth, parsed.flags);
		else if (first === "data-contribution" && second === "classifiers" && third === "delete") action = deleteDataClassifier(fourth, parsed.flags);
		else if (first === "guardrails" && second === "list") action = listGuardrails(parsed.flags);
		else if (first === "guardrails" && second === "create") action = createGuardrail(parsed.flags);
		else if (first === "guardrails" && second === "get") action = getGuardrail(third, parsed.flags);
		else if (first === "guardrails" && second === "update") action = updateGuardrail(third, parsed.flags);
		else if (first === "guardrails" && second === "delete") action = deleteGuardrail(third, parsed.flags);
		else if (first === "guardrails" && second === "list-keys") action = listGuardrailKeys(third, parsed.flags);
		else if (first === "guardrails" && second === "add-keys") action = addGuardrailKeys(third, parsed.flags);
		else if (first === "guardrails" && second === "remove-keys") action = removeGuardrailKeys(third, parsed.flags);
		else if (first === "guardrails" && second === "list-members") action = listGuardrailMembers(third, parsed.flags);
		else if (first === "guardrails" && second === "add-members") action = addGuardrailMembers(third, parsed.flags);
		else if (first === "guardrails" && second === "remove-members") action = removeGuardrailMembers(third, parsed.flags);
		else if (first === "guardrails" && second === "set-keys") action = setGuardrailKeys(third, parsed.flags);
		else if (first === "oauth-clients" && second === "list") action = listOauthClients(parsed.flags);
		else if (first === "oauth-clients" && second === "create") action = createOauthClient(parsed.flags);
		else if (first === "oauth-clients" && second === "get") action = getOauthClient(third, parsed.flags);
		else if (first === "oauth-clients" && second === "update") action = updateOauthClient(third, parsed.flags);
		else if (first === "oauth-clients" && second === "delete") action = deleteOauthClient(third, parsed.flags);
		else if (first === "oauth-clients" && second === "regenerate-secret") action = regenerateOauthClientSecret(third, parsed.flags);
		else if (first === "management-keys" && second === "list") action = listManagementKeys(parsed.flags);
		else if (first === "management-keys" && second === "create") action = createManagementKey(parsed.flags);
		else if (first === "management-keys" && second === "get") action = getManagementKey(third, parsed.flags);
		else if (first === "management-keys" && second === "update") action = updateManagementKey(third, parsed.flags);
		else if (first === "management-keys" && second === "delete") action = deleteManagementKey(third, parsed.flags);
		else if (first === "models" && second === "list") action = listModels(parsed.flags);
		else if (first === "models" && second === "get") action = getModel(third, parsed.flags);
		else if (first === "providers" && second === "list") action = listProviders(parsed.flags);
		else if (first === "organisations" && second === "list") action = listOrganisations(parsed.flags);
		else if (first === "endpoints" && second === "list") action = listEndpoints(parsed.flags);
		else if (first === "pricing" && second === "models") action = pricingModels(parsed.flags);
		else if (first === "pricing" && second === "get") action = pricingGet(parsed.command[2], parsed.flags);
		else if (first === "pricing" && second === "calculate") action = pricingCalculate(parsed.flags);
		else if (first === "credits" && second === "get") action = creditsGet(parsed.flags);
		else if (first === "credits" && second === "add") action = creditsAdd(parsed.flags);
		else if (first === "credits" && second === "topups" && third === "get") action = creditsTopupGet(fourth, parsed.flags);
		else if (first === "activity" && second === "list") action = activityList(parsed.flags);
		else if (first === "logs" && second === "list") action = logsList(parsed.flags);
		else if (first === "logs" && second === "get") action = logsGet(third, parsed.flags);
		else if (first === "analytics" && second === "get") action = analyticsGet(parsed.flags);
		else if (first === "generation" && second === "get") action = generationGet(parsed.flags);
		else if (first === "curie" && second === "run") action = runCurie(third, parsed.flags);
		else if (first === "webhooks" && second === "list") action = listWebhooks(parsed.flags);
		else if (first === "webhooks" && second === "create") action = createWebhook(parsed.flags);
		else if (first === "webhooks" && second === "get") action = getWebhook(third, parsed.flags);
		else if (first === "webhooks" && second === "update") action = updateWebhook(third, parsed.flags);
		else if (first === "webhooks" && second === "rotate-secret") action = rotateWebhookSecret(third, parsed.flags);
		else if (first === "webhooks" && second === "delete") action = deleteWebhook(third, parsed.flags);
		else if (first === "api" && second === "get") action = rawApi("GET", third, parsed.flags);
		else if (first === "api" && second === "post") action = rawApi("POST", third, parsed.flags);
		else if (first === "api" && second === "put") action = rawApi("PUT", third, parsed.flags);
		else if (first === "api" && second === "patch") action = rawApi("PATCH", third, parsed.flags);
		else if (first === "api" && second === "delete") action = rawApi("DELETE", third, parsed.flags);
		if (!action && isCommandGroup(parsed.command.join(" "))) {
			printHelp(parsed.command);
			return;
		}
		if (!action && await runManagementCommand(parsed.command, parsed.flags, managementDeps())) {
			action = Promise.resolve();
		}
		if (!action && await runParityCommand(parsed.command, parsed.flags, managementDeps())) {
			action = Promise.resolve();
		}
		// Keep the harness adapters and their YAML and JSONC parsers off the common startup path.
		if (!action) {
			const { isRunnerName, runRunnerCommand } = await import("./integrations/runners.js");
			if (first === "run") {
				if (!second || parsed.command.length > 2) throw new Error("Usage: phaseo run <cline|kilo|omp|muse|minimax> [flags] -- [harness args]");
				action = runRunnerCommand(second, parsed.flags, parsed.passthrough);
			} else if (isRunnerName(first)) {
				if (parsed.command.length > 1) throw new Error("Usage: phaseo <cline|kilo|omp|muse|minimax> [flags] -- [harness args]");
				action = runRunnerCommand(first, parsed.flags, parsed.passthrough);
			}
		}
		if (!action) {
			const { isIntegrationSetupName, runIntegrationCommand } = await import("./integrations/index.js");
			if (first === "setup") action = runIntegrationCommand(parsed.command, parsed.flags, { installMissing: true });
			else if (isIntegrationSetupName(first)) action = runIntegrationCommand(["setup", ...parsed.command], parsed.flags, { installMissing: true });
			else if (first === "integrations") action = runIntegrationCommand(parsed.command.slice(1), parsed.flags);
		}
		if (action) {
			await action;
			if (shouldPrintUpdateNoticeForCommand(parsed.command)) {
				await maybePrintUpdateNotice(json);
			}
			return;
		}
		throw new Error(unknownCommandMessage(parsed.command));
	} catch (error) {
		printError(error, { json });
		process.exitCode = 1;
	}
}

await main();
