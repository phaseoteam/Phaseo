// Render the desktop app with an owned fixture workspace and save screenshots.
// Usage: pnpm run build && electron scripts/ui-preview.mjs [--out=dir] [--theme=dark|light] [--states=a,b]
// With --demo the window stays open on the fixture workspace, chats stream canned
// replies from a local stand-in for the gateway, and DevTools listens on port 9333.
import { app, BrowserWindow, dialog, ipcMain, nativeTheme } from "electron";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import { demoId, fixtureModels, seedPreviewWorkspace, writeDemoCredential } from "./fixtures/previewWorkspace.mjs";
import { openFixtureStore } from "./fixtures/workspaceFixture.mjs";
import { javascriptLiteral } from "./javascript-literal.mjs";

const argument = (name, fallback) => process.argv.find(value => value.startsWith(`--${name}=`))?.slice(name.length + 3) ?? fallback;
const out = path.resolve(argument("out", "output/ui-preview"));
const theme = argument("theme", process.argv.includes("--demo") ? "system" : "dark");
const only = argument("states", "")?.split(",").filter(Boolean);
const demo = process.argv.includes("--demo");
process.on("unhandledRejection", reason => { console.error("Unhandled preview rejection", reason); app.exit(1); });
if (demo) app.commandLine.appendSwitch("remote-debugging-port", argument("port", "9333"));
// The demo is driven over DevTools while other windows cover it; keep it rendering so layout observers still run.
if (demo) app.commandLine.appendSwitch("disable-features", "CalculateNativeWinOcclusion");

const profile = mkdtempSync(path.join(tmpdir(), "phaseo-ui-preview-"));
app.setPath("userData", profile);
mkdirSync(path.join(profile, "workspace"), { recursive: true });
mkdirSync(out, { recursive: true });

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const demoReply = (model, question) => {
	const name = model.split("/").at(-1).replace(/-/g, " ").replace(/\b([a-z])/g, letter => letter.toUpperCase()).replace(/\bGpt\b/g, "GPT");
	const opening = { openai: "Short version:", google: "Here's how I'd think about it.", anthropic: "Good question. Let me break it down." }[model.split("/")[0]] ?? "Here's an overview.";
	return `${opening} This is a **demo reply from ${name}**, streamed by a local stand-in for the Phaseo gateway, so no tokens were spent.\n\nYou asked: _${question.slice(0, 160)}_\n\n1. **Streaming** – text arrives word by word, just like a real model.\n2. **Markdown** – lists, \`inline code\` and code blocks render as they stream.\n3. **Compare** – send one message to several models and read the answers side by side.\n\n\`\`\`ts\nconst reply = await phaseo.chat({ model: "${model}", messages });\n\`\`\`\n\nAnything else you'd like to try?`;
};
// The demo serves the live public catalog in the /v1/models shape, like the gateway's parameter_details normalisation.
const parameterDetail = value => value == null ? { supported: true } : typeof value === "boolean" ? { supported: value } : Array.isArray(value) ? { supported: true, values: value.filter(entry => entry != null) } : typeof value === "object" ? { supported: true, ...Object.fromEntries(Object.entries(value).filter(([, entry]) => entry != null)) } : { supported: true, default: value };
const parameterDetails = params => Array.isArray(params)
	? Object.fromEntries(params.flatMap(entry => {
		if (typeof entry === "string") return [[entry, { supported: true }]];
		const { param_id, name, id, ...detail } = entry ?? {}; const key = param_id ?? name ?? id;
		return typeof key === "string" && key.trim() ? [[key.trim(), parameterDetail(detail)]] : [];
	}))
	: params && typeof params === "object" ? Object.fromEntries(Object.entries(params).filter(([name]) => name !== "request").map(([name, value]) => [name, parameterDetail(value)])) : {};
const nativeCatalog = payload => {
	const rows = (Array.isArray(payload?.models) ? payload.models : []).filter(row => typeof row?.modelId === "string" && row.isAvailable !== false && row.capabilities?.includes("text.generate"));
	const grouped = new Map();
	for (const row of rows) grouped.set(row.modelId, [...grouped.get(row.modelId) ?? [], row]);
	return [...grouped].map(([id, providers]) => {
		const offers = providers.map(row => {
			const parameter_details = parameterDetails(row.capabilityParamsById?.["text.generate"]);
			const meter = price => typeof price === "number" ? { provider_id: row.providerId, unit: "token", unit_size: 1_000_000, price_per_unit: String(price), currency: "USD" } : null;
			return { provider: { id: row.providerId, name: row.providerName ?? null }, routable: true, endpoints: ["text.generate"], capabilities: { parameters: Object.keys(parameter_details), parameter_details }, pricing: { pricing_plan: "standard", meters: { input_tokens: meter(row.inputPricePerMillion), output_tokens: meter(row.outputPricePerMillion) } } };
		});
		const [first] = providers, parameter_details = Object.assign({}, ...offers.map(offer => offer.capabilities.parameter_details));
		return { id, name: first.modelName || id, organization: first.organisationId ? { id: first.organisationId, name: first.organisationName ?? null } : null, lifecycle: { status: first.modelStatus === "deprecated" ? "deprecated" : "active", released_at: first.releaseDate?.slice(0, 10) ?? null }, ...(Array.isArray(first.inputModalities) ? { modalities: { input: first.inputModalities, output: first.outputModalities ?? ["text"] } } : {}), capabilities: { endpoints: ["text.generate"], parameters: Object.keys(parameter_details), parameter_details }, offers };
	}).sort((left, right) => (right.lifecycle.released_at ?? "").localeCompare(left.lifecycle.released_at ?? ""));
};
let liveCatalog;
const catalog = () => liveCatalog ??= fetch("https://phaseo.app/api/_web/gateway/models?available_only=true", { signal: AbortSignal.timeout(20_000) })
	.then(response => { if (!response.ok) throw new Error(`HTTP ${response.status}`); return response.json(); })
	.then(payload => { const models = nativeCatalog(payload); if (!models.length) throw new Error("no text models"); console.log(`Serving ${models.length} live catalog models.`); return models; })
	// A failed fetch is retried on the next request rather than pinning the demo to the fixtures.
	.catch(error => { console.warn(`Live catalog unavailable (${error.message}); serving the fixture models.`); liveCatalog = undefined; return undefined; });
let gatewayPort = 0;
if (demo) {
	const server = createServer(async (request, response) => {
		if (request.method === "GET" && request.url?.startsWith("/v1/models")) {
			const live = await catalog();
			response.writeHead(200, { "Content-Type": "application/json" });
			if (!live) { response.end(JSON.stringify({ object: "list", data: models.map(model => ({ id: model.id, name: model.name, organization: { id: model.organisationId, name: model.organisationName }, lifecycle: { released_at: model.releaseDate } })) })); return; }
			const url = new URL(request.url, "http://127.0.0.1"), offset = Math.max(0, Number.parseInt(url.searchParams.get("offset") ?? "0", 10) || 0), limit = Math.min(250, Math.max(1, Number.parseInt(url.searchParams.get("limit") ?? "250", 10) || 250));
			response.end(JSON.stringify({ ok: true, offset, limit, total: live.length, models: live.slice(offset, offset + limit) }));
			return;
		}
		// Code chats on Phaseo stream through /responses: answer with the canned reply as Responses events.
		if (request.method === "POST" && request.url?.endsWith("/responses")) {
			let body = "";
			request.on("data", chunk => { body += chunk; });
			request.on("end", async () => {
				const { model, input } = JSON.parse(body);
				const textOf = content => typeof content === "string" ? content : Array.isArray(content) ? content.map(part => part?.text ?? "").join("") : "";
				const question = textOf((Array.isArray(input) ? [...input].reverse().find(item => item?.role === "user") : { content: input })?.content);
				const reply = demoReply(model, question || "your message");
				response.writeHead(200, { "Content-Type": "text/event-stream", "Cache-Control": "no-cache" });
				await sleep(500);
				const send = packet => response.write(`event: ${packet.type}\ndata: ${JSON.stringify(packet)}\n\n`);
				for (const piece of reply.match(/\S+\s*|\n+/g)) { send({ type: "response.output_text.delta", output_index: 0, content_index: 0, delta: piece }); await sleep(28); }
				const item = { type: "message", id: "msg_demo", role: "assistant", status: "completed", content: [{ type: "output_text", text: reply }] };
				send({ type: "response.output_item.done", output_index: 0, item });
				// Priced like the gateway, at $3/M input and $15/M output.
				const prompt = Math.ceil(body.length / 4), completion = Math.ceil(reply.length / 4);
				const usage = { input_tokens: prompt, output_tokens: completion, total_tokens: prompt + completion, pricing_breakdown: { total_nanos: prompt * 3000 + completion * 15000, currency: "USD" } };
				send({ type: "response.completed", response: { id: `resp_demo_${Date.now()}`, object: "response", model, status: "completed", output: [item], usage } });
				response.end();
			});
			return;
		}
		if (request.method !== "POST" || !request.url?.endsWith("/chat/completions")) { response.writeHead(404).end(); return; }
		let body = "";
		request.on("data", chunk => { body += chunk; });
		request.on("end", async () => {
			const { model, messages, tools, stream } = JSON.parse(body);
			const question = [...messages].reverse().find(message => message.role === "user")?.content;
			const last = messages.at(-1), lastText = typeof last?.content === "string" ? last.content : "";
			// Autopilot's model (one non-streamed call): answer with the first option, approve plans, and send one follow-up before calling a task done.
			if (stream === false && String(messages[0]?.content ?? "").startsWith("You are Autopilot")) {
				const ask = String(lastText), option = /"value": "([^"]*)"/.exec(ask)?.[1], id = /"id": "([^"]*)"/.exec(ask)?.[1];
				const verdict = ask.includes("The agent asks:") ? (id && option !== undefined ? { decision: "answer", answers: { [id]: [option] }, reason: "The first option fits the task." } : { decision: "escalate", reason: "Only you can answer this one." })
					: ask.includes("proposes this plan") ? { decision: "accept", reason: "The plan covers the task." }
					: ask.includes("asks to:") ? { decision: "accept", reason: "Needed for the task." }
					: ask.includes("finished a turn") ? (/has sent 0 follow-ups/.test(ask) ? { status: "continue", message: "Double-check the result, then summarise what changed.", reason: "Not verified yet." } : { status: "done", summary: "The demo task is done and checked." })
					: { decision: "escalate", reason: "This demo can't answer forms." };
				const usage = { prompt_tokens: Math.ceil(body.length / 4), completion_tokens: 40, total_tokens: Math.ceil(body.length / 4) + 40, pricing: { total_nanos: Math.ceil(body.length / 4) * 3000 + 40 * 15000, currency: "USD" } };
				await sleep(400);
				response.writeHead(200, { "Content-Type": "application/json" });
				response.end(JSON.stringify({ choices: [{ index: 0, message: { role: "assistant", content: JSON.stringify(verdict) }, finish_reason: "stop" }], usage }));
				return;
			}
			// The title model's other non-streamed calls (chat titles, Write message): a short canned answer, so no tokens are spent.
			if (stream === false) {
				const asks = JSON.stringify(messages).toLowerCase();
				const content = asks.includes("commit message") ? "Tighten the October draft\n\nDemo message from the local stand-in gateway; no tokens were spent." : "Demo title";
				await sleep(400);
				response.writeHead(200, { "Content-Type": "application/json" });
				response.end(JSON.stringify({ choices: [{ index: 0, message: { role: "assistant", content }, finish_reason: "stop" }], usage: { prompt_tokens: Math.ceil(body.length / 4), completion_tokens: 12, total_tokens: Math.ceil(body.length / 4) + 12 } }));
				return;
			}
			response.writeHead(200, { "Content-Type": "text/event-stream", "Cache-Control": "no-cache" });
			await sleep(500);
			const send = packet => response.write(`data: ${JSON.stringify(packet)}\n\n`);
			// Orchestration demo: asked for agents, the stand-in delegates two background tasks to its own model.
			if (last?.role === "user" && /\bagents?\b/i.test(lastText) && !lastText.startsWith("Delegated agent") && tools?.some(tool => tool.function?.name === "delegate_task")) {
				const tasks = [["Research pricing", "List three facts about how model gateways price tokens."], ["Draft summary", "Write a two-sentence summary of why teams use a model gateway."]];
				tasks.forEach(([title, prompt], index) => send({ choices: [{ index: 0, delta: { tool_calls: [{ index, id: `call_${index}`, type: "function", function: { name: "delegate_task", arguments: JSON.stringify({ requestId: `demo-${index}-${Date.now()}`, title, prompt, background: true, harness: "phaseo", model }) } }] } }] }));
				send({ choices: [{ index: 0, delta: {}, finish_reason: "tool_calls" }] }); response.write("data: [DONE]\n\n"); response.end(); return;
			}
			const reply = last?.role === "tool" ? "I've started two agents in the background, one researching pricing and one drafting a summary. I'll pull their results together when they report back."
				: lastText.startsWith("Delegated agent") ? `Both agents have reported back. Here's the combined picture:\n\n- **Pricing research** came back with three facts about token pricing.\n- **Summary draft** gave a two-sentence overview.\n\nWant me to merge them into one note?`
				: demoReply(model, typeof question === "string" ? question : "your message");
			for (const piece of reply.match(/\S+\s*|\n+/g)) {
				response.write(`data: ${JSON.stringify({ choices: [{ index: 0, delta: { content: piece } }] })}\n\n`);
				await sleep(28);
			}
			// Priced like the gateway: a usage frame after the finish, at $3/M input and $15/M output.
			const prompt = Math.ceil(body.length / 4), completion = Math.ceil(reply.length / 4);
			const usage = { prompt_tokens: prompt, completion_tokens: completion, total_tokens: prompt + completion, pricing: { total_nanos: prompt * 3000 + completion * 15000, currency: "USD" } };
			response.write(`data: ${JSON.stringify({ choices: [{ index: 0, delta: {}, finish_reason: "stop" }] })}\n\ndata: ${JSON.stringify({ choices: [], usage })}\n\ndata: [DONE]\n\n`);
			response.end();
		});
	});
	await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
	gatewayPort = server.address().port;
	// Store the fixture account's key the way the app does on Windows (DPAPI with the app's entropy).
	writeDemoCredential(profile);
}

const now = Date.now();
await seedPreviewWorkspace(profile, {
	demo, gatewayPort, gateway: argument("gateway", ""), repo: argument("repo", ""),
	// --stress[=chats] adds a year of history (default 2,000 chats, a tenth archived) and four very long chats, to check loading times.
	stress: process.argv.includes("--stress") ? 2000 : Number(argument("stress", "0")),
	// --groups turns on Thread groups, for the groups-* states.
	groups: process.argv.includes("--groups"),
	// --claude-transcripts <folder> and --codex-transcripts <folder> add transcript folders, as Settings' Usage sources would.
	transcripts: { claude: argument("claude-transcripts", ""), codex: argument("codex-transcripts", "") },
	// --images adds a chat whose reply shows an image, for the image viewer.
	images: process.argv.includes("--images"),
	now,
});
const at = minutes => new Date(now - minutes * 60_000).toISOString();
const seedAgents = async () => {
	const store = await openFixtureStore(path.join(profile, "workspace", "workspace.sqlite"));
	try {
		const parent = demoId("revoke");
		const agent = (name, fields) => store.saveTask({ id: demoId(name), harness: "phaseo", accountId: "phaseo-account", model: "anthropic/claude-sonnet-5.5", mode: "code", projectId: "phaseo", status: "running", pinned: false, archived: false, queue: [], messages: [], activities: [], createdAt: at(fields.age), updatedAt: at(1), ...fields });
		store.saveTask({ ...store.getTask(parent), status: "running" });
		agent("agent-tests", { title: "Write sign-out revoke tests", age: 9, model: "openai/gpt-6", delegation: { parentTaskId: parent, requestId: "tests", role: "tester" } });
		agent("agent-fixtures", { title: "Build expired-token fixtures", age: 6, model: "google/gemini-3.5-flash", delegation: { parentTaskId: demoId("agent-tests"), requestId: "fixtures" } });
		agent("agent-docs", { title: "Update the sign-out docs", age: 8, status: "waiting", questions: [{ id: "q1", responseMode: "message", questions: [{ id: "scope", header: "Scope", question: "Document the desktop app only, or the web too?", options: [{ label: "Desktop only" }, { label: "Both" }] }] }], delegation: { parentTaskId: parent, requestId: "docs", role: "writer" } });
		agent("agent-audit", { title: "Audit other token stores", age: 11, status: "completed", updatedAt: at(4), delegation: { parentTaskId: parent, requestId: "audit" } });
	} finally { store.close(); }
};
const models = fixtureModels(now);

await import("../dist/main/index.mjs");
const replace = (channel, handler) => { ipcMain.removeHandler(channel); ipcMain.handle(channel, handler); };
// A state's `pick` answers the next file pickers (Attach files), since the native dialog can't be driven.
const picks = [], showOpenDialog = dialog.showOpenDialog.bind(dialog);
dialog.showOpenDialog = async (...args) => picks.length ? { canceled: false, filePaths: picks.splice(0) } : showOpenDialog(...args);

app.whenReady().then(async () => {
	nativeTheme.themeSource = theme;
	if (!demo) { replace("workspace:models", () => models); replace("workspace:refresh-models", () => models); }
	// Screenshots hide local agents so they look the same on every machine; the demo uses real detection.
	if (!demo) { replace("workspace:installations", () => []); replace("workspace:connected-harnesses", () => []); }
	// Settings → MCP servers' "Found in your agents" reads the real agents' files; captures show sample servers instead.
	if (!demo) replace("workspace:agent-mcp-servers", () => [
		{ key: "a".repeat(32), name: "github", transport: "http", target: "https://api.githubcopilot.com/mcp/", sources: [{ agent: "claude", file: "~/.claude.json" }, { agent: "codex", file: "~/.codex/config.toml" }], secrets: ["Authorization"], missing: [], leftOut: [], added: false },
		{ key: "b".repeat(32), name: "playwright", transport: "stdio", target: "npx @playwright/mcp@latest", sources: [{ agent: "codex", file: "~/.codex/config.toml" }], secrets: [], missing: [], leftOut: ["startup_timeout_sec"], added: true },
		{ key: "c".repeat(32), name: "linear", transport: "stdio", target: "npx -y mcp-remote https://mcp.linear.app/sse", sources: [{ agent: "opencode", file: "~/.config/opencode/opencode.json" }], secrets: ["LINEAR_TEAM"], missing: ["LINEAR_API_KEY"], leftOut: [], added: false },
		{ key: "d".repeat(32), name: "postgres", transport: "stdio", target: "uvx postgres-mcp --access-mode=restricted", sources: [{ agent: "claude", file: "~/code/phaseo/.mcp.json", project: "~/code/phaseo" }], projectId: undefined, secrets: ["DATABASE_URI"], missing: [], leftOut: [], disabled: true, added: false },
		{ key: "e".repeat(32), name: "context", transport: "http", target: "https://mcp.example.com/sse", sources: [{ agent: "cursor", file: "~/.cursor/mcp.json" }], secrets: [], missing: [], leftOut: [], added: false, problem: "Uses SSE, which Phaseo doesn't connect to. Add its streamable HTTP address by hand if it has one." },
	]);
	// Usage priced at sample catalogue rates and with sample pull request counts, so captures never call the gateway or GitHub.
	if (!demo) {
		const rates = { "claude-opus-5-5": { input: 5, output: 25, cacheRead: 0.5, cacheWrite: 6.25 }, "claude-sonnet-5-5": { input: 3, output: 15, cacheRead: 0.3, cacheWrite: 3.75 }, "gpt-6-1": { input: 2, output: 12, cacheRead: 0.2 } };
		const matchKey = id => id.toLowerCase().replace(/^[^/]+\//, "").replace(/-\d{8}$/, "").replace(/[._]/g, "-");
		let usageStore;
		replace("workspace:usage-report", async (_event, period) => {
			usageStore ??= await openFixtureStore(path.join(profile, "workspace", "workspace.sqlite"));
			const report = usageStore.usageReport(period, model => rates[matchKey(model)]);
			return { ...report, activity: { ...report.activity, pullRequests: { opened: period === "today" ? 3 : 11, merged: period === "today" ? 2 : 9 } } };
		});
	}
	let window;
	for (let attempt = 0; attempt < 200 && !(window = BrowserWindow.getAllWindows()[0]); attempt++) await new Promise(resolve => setTimeout(resolve, 50));
	if (!window) throw new Error("The desktop window did not open.");
	window.setContentSize(1440, 900);
	if (window.webContents.isLoading()) await new Promise(resolve => window.webContents.once("did-finish-load", resolve));
	const run = code => window.webContents.executeJavaScript(code, true);
	const settle = (ms = 900) => new Promise(resolve => setTimeout(resolve, ms));
	if (demo) {
		// The first page starts a limits check on load; once its quick writes land, clearing leaves nothing that says "just checked".
		await settle(2000);
		await run(`localStorage.clear(); localStorage.setItem("phaseo.desktop.workspaceMode", '"chat"');`);
		window.webContents.reload();
		window.webContents.setBackgroundThrottling(false);
		window.center(); window.show(); window.focus();
		console.log(`Demo running. Gateway stand-in on port ${gatewayPort}; DevTools on ${argument("port", "9333")}. Close the window to finish.`);
		return;
	}
	const states = {
		"chat-home": { storage: { "phaseo.desktop.workspaceMode": "chat" } },
		"chat-thread": { storage: { "phaseo.desktop.workspaceMode": "chat", "phaseo.desktop.selectedTask": demoId("pricing") } },
		"code-thread": { storage: { "phaseo.desktop.workspaceMode": "code", "phaseo.desktop.selectedTask": demoId("usage-fix"), "phaseo.desktop.rightPanel": "changes" } },
		"code-home": { storage: { "phaseo.desktop.workspaceMode": "code", "phaseo.desktop.newChatProject": "phaseo" } },
		// Thread groups (run with --groups): a group of three chats across two projects in Code, and a group beside a comparison in Chat.
		"groups-code": { storage: { "phaseo.desktop.workspaceMode": "code", "phaseo.desktop.selectedTask": demoId("usage-fix"), "phaseo.desktop.sidebar.workingSection": true } },
		"groups-code-menu": { storage: { "phaseo.desktop.workspaceMode": "code", "phaseo.desktop.selectedTask": demoId("usage-fix") }, script: `document.querySelector('[data-group-id="signin-usage"]').dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: 120, clientY: 220, button: 2 }))` },
		"groups-code-collapsed": { storage: { "phaseo.desktop.workspaceMode": "code", "phaseo.desktop.sidebar.collapsedGroups": ["signin-usage"] } },
		"groups-chat": { storage: { "phaseo.desktop.workspaceMode": "chat", "phaseo.desktop.selectedTask": demoId("notes") } },
		"groups-new-chat": { storage: { "phaseo.desktop.workspaceMode": "code", "phaseo.desktop.newChatProject": "blog", "phaseo.desktop.newChatGroup": { id: "signin-usage", name: "Sign-in usage fix" } } },
		"work-log": { storage: { "phaseo.desktop.workspaceMode": "code", "phaseo.desktop.selectedTask": demoId("usage-fix") }, script: `[...document.querySelectorAll('main button[aria-expanded]')].find(button => /Worked/.test(button.textContent))?.click()` },
		"model-picker": { storage: { "phaseo.desktop.workspaceMode": "chat", "phaseo.desktop.favouriteModels": ["phaseo:anthropic/claude-opus-5.5", "phaseo:openai/gpt-6"] }, script: `document.querySelector('[aria-label="Choose model"]').click()` },
		"model-search": { storage: { "phaseo.desktop.workspaceMode": "chat" }, script: `(async () => { document.querySelector('[aria-label="Choose model"]').click(); await new Promise(r => setTimeout(r, 400)); const input = document.querySelector('[aria-label="Search models"]'); const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set; set.call(input, 'gem'); input.dispatchEvent(new Event('input', { bubbles: true })); })()` },
		// Workspace rules hide models: the picker says how many, and a search for a hidden one says so.
		"model-access": { storage: { "phaseo.desktop.workspaceMode": "chat" }, access: { restricted: true, hiddenModelCount: 214, hiddenModels: [{ id: "deepseek/deepseek-v4", name: "DeepSeek V4" }, { id: "moonshotai/kimi-k3.1-pro", name: "Kimi K3.1 Pro" }], limitedModelCount: 18 }, script: `document.querySelector('[aria-label="Choose model"]').click()` },
		"model-access-search": { storage: { "phaseo.desktop.workspaceMode": "chat" }, access: { restricted: true, hiddenModelCount: 214, hiddenModels: [{ id: "deepseek/deepseek-v4", name: "DeepSeek V4" }], limitedModelCount: 0 }, script: `(async () => { document.querySelector('[aria-label="Choose model"]').click(); await new Promise(r => setTimeout(r, 400)); const input = document.querySelector('[aria-label="Search models"]'); const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set; set.call(input, 'deepseek'); input.dispatchEvent(new Event('input', { bubbles: true })); })()` },
		"model-compare": { storage: { "phaseo.desktop.workspaceMode": "chat" }, script: `(async () => { const wait = ms => new Promise(r => setTimeout(r, ms)); document.querySelector('[aria-label="Choose model"]').click(); await wait(500); for (const name of ['GPT-6', 'Gemini 3.5 Pro']) { const item = [...document.querySelectorAll('#model-picker-list [role=option]')].find(node => node.textContent.trim().endsWith(name)); item.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, ctrlKey: true })); item.dispatchEvent(new MouseEvent('click', { bubbles: true, ctrlKey: true })); await wait(250); } document.activeElement.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); })()` },
		"code-files": { storage: { "phaseo.desktop.workspaceMode": "code", "phaseo.desktop.selectedTask": demoId("usage-fix"), "phaseo.desktop.rightPanel": "changes", "phaseo.desktop.filesTab": "files" } },
		"compare-hover": { storage: { "phaseo.desktop.workspaceMode": "chat", "phaseo.desktop.compareGroups": [{ id: "compare-1", title: "What does a 10k-token prompt with a 2k-token answer cost?", taskIds: ["pricing", "pricing-gpt", "pricing-gemini"].map(demoId), createdAt: at(30) }] }, hover: "aside [data-slot=tooltip-trigger]:nth-child(2)" },
		"compare": { storage: { "phaseo.desktop.workspaceMode": "chat", "phaseo.desktop.selectedCompare": "compare-1", "phaseo.desktop.compareGroups": [{ id: "compare-1", title: "What does a 10k-token prompt with a 2k-token answer cost?", taskIds: ["pricing", "pricing-gpt", "pricing-gemini"].map(demoId), createdAt: at(30) }] } },
		"settings": { storage: { "phaseo.desktop.workspaceMode": "chat", "phaseo.desktop.selectedTask": demoId("pricing") }, script: `document.querySelector('[aria-label="Settings"]').click()` },
		// The footer: the profile as an avatar with its menu open, beside Usage, Scheduled tasks and Settings.
		"profile-menu": { storage: { "phaseo.desktop.workspaceMode": "code" }, script: `(async () => { const b = document.querySelector('aside button[aria-label^="Profile"]'); const o = { bubbles: true, cancelable: true, button: 0, buttons: 1, pointerId: 1, pointerType: "mouse", isPrimary: true }; b.dispatchEvent(new PointerEvent("pointerdown", o)); b.dispatchEvent(new MouseEvent("mousedown", o)); b.dispatchEvent(new PointerEvent("pointerup", { ...o, buttons: 0 })); b.dispatchEvent(new MouseEvent("mouseup", { ...o, buttons: 0 })); b.dispatchEvent(new MouseEvent("click", { ...o, buttons: 0 })); })()` },
		"usage": { storage: { "phaseo.desktop.workspaceMode": "code", "phaseo.desktop.usagePeriod": "today", "phaseo.desktop.usageView": "cost" }, script: `document.querySelector('aside button[aria-label="Usage"]')?.click()` },
		"usage-month": { storage: { "phaseo.desktop.workspaceMode": "code", "phaseo.desktop.usagePeriod": "30d", "phaseo.desktop.usageView": "cost" }, script: `document.querySelector('aside button[aria-label="Usage"]')?.click()` },
		"usage-tokens": { storage: { "phaseo.desktop.workspaceMode": "code", "phaseo.desktop.usagePeriod": "7d", "phaseo.desktop.usageView": "tokens" }, script: `document.querySelector('aside button[aria-label="Usage"]')?.click()` },
		"inbox": { storage: { "phaseo.desktop.workspaceMode": "code" }, script: `[...document.querySelectorAll('aside button')].find(button => button.textContent.startsWith('Inbox'))?.click()` },
		// Orbits: the page with what they wait on, New Orbit, and an Orbit's home chat with its panel.
		"orbits": { storage: { "phaseo.desktop.workspaceMode": "orbits" } },
		"orbits-new": { storage: { "phaseo.desktop.workspaceMode": "orbits" }, script: `(async () => { await new Promise(r => setTimeout(r, 500)); [...document.querySelectorAll('aside button')].find(button => button.textContent.includes('New Orbit'))?.click(); })()` },
		"orbit-profile": { storage: { "phaseo.desktop.workspaceMode": "orbits", "phaseo.desktop.selectedTask": demoId("orbit-checkout"), "phaseo.desktop.orbitDetails.Job": false, "phaseo.desktop.orbitDetails.Plan": false, "phaseo.desktop.orbitDetails.Picture": true, "phaseo.desktop.orbitDetails.Personality": true, "phaseo.desktop.orbitDetails.Behaviour": true } },
		"orbit-checkins": { storage: { "phaseo.desktop.workspaceMode": "orbits", "phaseo.desktop.selectedTask": demoId("orbit-checkout"), "phaseo.desktop.orbitDetails.Job": false, "phaseo.desktop.orbitDetails.Plan": false, "phaseo.desktop.orbitDetails.Behaviour": true, "phaseo.desktop.orbitDetails.Check-ins and alerts": true } },
		"orbit-companion": { storage: { "phaseo.desktop.workspaceMode": "chat", "phaseo.desktop.selectedTask": demoId("pricing"), "phaseo.desktop.orbitCompanion": { awake: true, orbitId: "orbit-checkout" } } },
		"orbit-chat": { storage: { "phaseo.desktop.workspaceMode": "orbits", "phaseo.desktop.selectedTask": demoId("orbit-checkout") } },
		"orbit-picker": { storage: { "phaseo.desktop.workspaceMode": "orbits" }, script: `(async () => { const wait = ms => new Promise(r => setTimeout(r, ms)); await wait(500); [...document.querySelectorAll('aside button')].find(button => button.textContent.includes('New Orbit'))?.click(); await wait(600); document.querySelector('[aria-label=\"Choose an icon or emoji\"]')?.click(); await wait(900); })()` },
		"orbit-picker-search": { storage: { "phaseo.desktop.workspaceMode": "orbits" }, script: `(async () => { const wait = ms => new Promise(r => setTimeout(r, ms)); await wait(500); [...document.querySelectorAll('aside button')].find(button => button.textContent.includes('New Orbit'))?.click(); await wait(600); document.querySelector('[aria-label=\"Choose an icon or emoji\"]')?.click(); await wait(900); const type = async text => { const input = document.querySelector('[role=combobox]'); Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, text); input.dispatchEvent(new Event('input', { bubbles: true })); await wait(900); }; await type('money'); })()` },
		"orbit-picker-emoji": { storage: { "phaseo.desktop.workspaceMode": "orbits" }, script: `(async () => { const wait = ms => new Promise(r => setTimeout(r, ms)); await wait(500); [...document.querySelectorAll('aside button')].find(button => button.textContent.includes('New Orbit'))?.click(); await wait(600); document.querySelector('[aria-label=\"Choose an icon or emoji\"]')?.click(); await wait(900); [...document.querySelectorAll('[role=tab]')].find(tab => tab.textContent === 'Emoji')?.click(); await wait(1500); })()` },
		"picker-perf": { storage: { "phaseo.desktop.workspaceMode": "orbits" }, script: "(async () => {\n\tconst wait = ms => new Promise(r => setTimeout(r, ms));\n\tconst frame = () => new Promise(r => requestAnimationFrame(() => r()));\n\tconst until = async (test, limit = 5000) => { const start = performance.now(); while (!test()) { if (performance.now() - start > limit) return -1; await frame(); } return performance.now() - start; };\n\tconst long = []; new PerformanceObserver(list => { for (const entry of list.getEntries()) long.push(Math.round(entry.duration)); }).observe({ type: \"longtask\", buffered: false });\n\tconst result = {};\n\tawait wait(500);\n\t[...document.querySelectorAll(\"aside button\")].find(button => button.textContent.includes(\"New Orbit\"))?.click();\n\tawait wait(800);\n\tconst grid = () => document.getElementById(\"picture-picker-grid\");\n\tconst visible = () => [...(grid()?.querySelectorAll(\"[role=option]\") ?? [])];\n\tconst drawn = () => visible().filter(button => button.querySelector(\"svg\") || button.textContent.trim()).length;\n\t// Open (first time: loads the tags chunk and the icons in view).\n\tlet start = performance.now();\n\tdocument.querySelector(\"[aria-label='Choose an icon or emoji']\").click();\n\tresult.openFirstOptionMs = Math.round(await until(() => visible().length > 0) + 0);\n\tresult.openAllDrawnMs = Math.round(performance.now() - start + await until(() => visible().length > 0 && drawn() === visible().length));\n\tresult.optionsInDom = visible().length;\n\t// Typing, one key at a time.\n\tconst input = document.querySelector(\"[role=combobox]\");\n\tconst setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, \"value\").set;\n\tconst typeTimes = [];\n\tfor (const text of [\"m\", \"mo\", \"mon\", \"mone\", \"money\", \"money \", \"money c\"]) {\n\t\tstart = performance.now(); setter.call(input, text); input.dispatchEvent(new Event(\"input\", { bubbles: true })); await frame(); await frame();\n\t\ttypeTimes.push(Math.round(performance.now() - start));\n\t}\n\tresult.keystrokeMs = typeTimes;\n\tsetter.call(input, \"\"); input.dispatchEvent(new Event(\"input\", { bubbles: true })); await wait(300);\n\t// Scroll the whole list (about 2,000 icons) as fast as one step a frame.\n\tconst view = grid(); const frames = []; let blankSteps = 0, steps = 0; long.length = 0;\n\tlet last = performance.now();\n\tfor (let top = 0; top < view.scrollHeight; top += 400) {\n\t\tview.scrollTop = top; await frame(); const now = performance.now(); frames.push(now - last); last = now; steps++;\n\t\tif (drawn() < visible().length) blankSteps++;\n\t}\n\tframes.sort((a, b) => a - b);\n\tresult.scroll = { steps, medianFrameMs: Math.round(frames[frames.length >> 1]), p95FrameMs: Math.round(frames[Math.floor(frames.length * 0.95)]), maxFrameMs: Math.round(frames.at(-1)), stepsWithBlankTiles: blankSteps, longTasks: [...long] };\n\tresult.blankAfterStopMs = Math.round(await until(() => drawn() === visible().length));\n\t// Emoji tab, cold (loads and parses the emoji data).\n\tlong.length = 0; start = performance.now();\n\t[...document.querySelectorAll(\"[role=tab]\")].find(tab => tab.textContent === \"Emoji\").click();\n\tawait until(() => visible().some(button => button.textContent.trim()));\n\tresult.emojiFirstOpenMs = Math.round(performance.now() - start); result.emojiLongTasks = [...long];\n\tconst emojiTimes = [];\n\tfor (const text of [\"c\", \"ca\", \"cat\", \"cat f\", \"\", \"c\", \"ca\", \"cat\"]) { start = performance.now(); setter.call(input, text); input.dispatchEvent(new Event(\"input\", { bubbles: true })); await frame(); await frame(); emojiTimes.push(Math.round(performance.now() - start)); }\n\tresult.emojiKeystrokeMs = emojiTimes;\n\t// Hovering re-renders the footer; time a sweep across a row.\n\tsetter.call(input, \"\"); input.dispatchEvent(new Event(\"input\", { bubbles: true })); await wait(300);\n\tstart = performance.now();\n\tfor (const button of visible().slice(0, 40)) { button.dispatchEvent(new MouseEvent(\"mouseover\", { bubbles: true })); await frame(); }\n\tresult.hoverPerItemMs = Math.round((performance.now() - start) / 40 * 10) / 10;\n\tresult.jsHeapMB = Math.round(performance.memory?.usedJSHeapSize / 1e6);\n\twindow.__perf = result;\n})()\n", inspect: "JSON.stringify(window.__perf)" },
		"orbit-scout": { storage: { "phaseo.desktop.workspaceMode": "orbits", "phaseo.desktop.selectedTask": demoId("orbit-scout"), "phaseo.desktop.orbitDetails.Job": true, "phaseo.desktop.orbitDetails.Plan": false, "phaseo.desktop.orbitDetails.Connections": true } },
		// Sample subscription limits, read as just checked so the rings don't start the real agents.
		"rings": { storage: { "phaseo.desktop.workspaceMode": "code", "phaseo.desktop.usageLimits": { checkedAt: Date.now(),
			// Two more Claude accounts on a usage hub, so the weekly ring splits into one arc per account.
			hubs: [{ id: "hub-1", label: "Home hub", url: "http://127.0.0.1:8317", createdAt: new Date().toISOString() }],
			snapshots: { "hub-1": { hubId: "hub-1", checkedAt: new Date().toISOString(), skipped: 0, accounts: [
				{ id: "work.json", provider: "claude", email: "work@example.com", status: { checkedAt: new Date().toISOString(), authenticated: true, plan: "Claude Max", usage: [{ id: "claude", name: "Claude", primary: { usedPercent: 20, windowDurationMins: 300, resetsAt: Math.floor(Date.now() / 1000) + 9000 }, secondary: { usedPercent: 60, windowDurationMins: 10080, resetsAt: Math.floor(Date.now() / 1000) + 180000 }, spendControlReached: null }] } },
				{ id: "spare.json", provider: "claude", email: "spare@example.com", status: { checkedAt: new Date().toISOString(), authenticated: true, plan: "Claude Pro", usage: [{ id: "claude", name: "Claude", primary: { usedPercent: 70, windowDurationMins: 300, resetsAt: Math.floor(Date.now() / 1000) + 4000 }, secondary: { usedPercent: 95, windowDurationMins: 10080, resetsAt: Math.floor(Date.now() / 1000) + 50000 }, spendControlReached: null }] } },
			] } },
			statuses: {
			claude: { checkedAt: new Date().toISOString(), authenticated: true, plan: "Claude Max", identity: "you@example.com", usage: [{ id: "claude", name: "Claude", primary: { usedPercent: 38, windowDurationMins: 300, resetsAt: Math.floor(Date.now() / 1000) + 8040 }, secondary: { usedPercent: 61, windowDurationMins: 10080, resetsAt: Math.floor(Date.now() / 1000) + 266400 }, spendControlReached: null }] },
			codex: { checkedAt: new Date().toISOString(), authenticated: true, plan: "ChatGPT Pro", identity: "you@example.com", usage: [{ id: "codex", name: "Codex", primary: { usedPercent: 12, windowDurationMins: 300, resetsAt: Math.floor(Date.now() / 1000) + 11200 }, secondary: { usedPercent: 93, windowDurationMins: 10080, resetsAt: Math.floor(Date.now() / 1000) + 97200 }, spendControlReached: null }] },
		} } }, script: `document.querySelector('[aria-label^="Usage limits"]')?.click()` },
		// Six plans across two providers: the row shows the three that matter and a count; the popover lists all six.
		"rings-many": (() => {
			const hours = hours => Math.floor(Date.now() / 1000) + hours * 3600;
			const claude = (id, plan, fiveHour, fable) => ({ id: `${id}.json`, provider: "claude", email: `${id}@example.com`, status: { checkedAt: new Date().toISOString(), authenticated: true, plan, usage: [{ id: "claude", name: "Claude", primary: { usedPercent: fiveHour, windowDurationMins: 300, resetsAt: hours(2) }, secondary: null, spendControlReached: null }, ...fable === undefined ? [] : [{ id: "claude:Fable", name: "Fable weekly", primary: { usedPercent: fable, windowDurationMins: 10080, resetsAt: hours(90) }, secondary: null, spendControlReached: null }]] } });
			const accounts = [claude("premium-1", "Team premium 5x", 20, 10), claude("premium-2", "Team premium 5x", 35, 30), claude("standard-1", "Team standard", 92), claude("standard-2", "Team standard", 80), claude("max", "Claude Max 20x", 15, 5), claude("pro", "Claude Pro", 40),
				{ id: "plus.json", provider: "codex", email: "plus@example.com", status: { checkedAt: new Date().toISOString(), authenticated: true, plan: "ChatGPT Plus", usage: [{ id: "codex", name: "Codex", primary: { usedPercent: 30, windowDurationMins: 300, resetsAt: hours(3) }, secondary: { usedPercent: 45, windowDurationMins: 10080, resetsAt: hours(100) }, spendControlReached: null }] } }];
			return { storage: { "phaseo.desktop.workspaceMode": "code", "phaseo.desktop.usageLimits": { checkedAt: Date.now(),
				hubs: [{ id: "hub-1", label: "Team hub", url: "http://127.0.0.1:8317", createdAt: new Date().toISOString() }],
				snapshots: { "hub-1": { hubId: "hub-1", checkedAt: new Date().toISOString(), skipped: 0, accounts } },
				statuses: { codex: { checkedAt: new Date().toISOString(), authenticated: true, plan: "ChatGPT Pro", identity: "you@example.com", usage: [{ id: "codex", name: "Codex", primary: { usedPercent: 12, windowDurationMins: 300, resetsAt: hours(4) }, secondary: { usedPercent: 6, windowDurationMins: 10080, resetsAt: hours(140) }, spendControlReached: null }] } },
			} }, script: `(async () => { document.querySelector('[aria-label^="Usage limits"]')?.click(); await new Promise(r => setTimeout(r, 400)); document.querySelector('section[aria-label^="Claude Max 20x"] button[aria-expanded]')?.click(); })()` };
		})(),
		// The Agents tab on a chat with agents working, one waiting on a question and one done (seeded after start-up,
		// which would otherwise mark the working ones stopped); the sidebar row shows that an agent needs input.
		"agents-panel": { prepare: () => seedAgents(), storage: { "phaseo.desktop.workspaceMode": "code", "phaseo.desktop.selectedTask": demoId("revoke"), "phaseo.desktop.rightPanel": "agents" } },
		"agents-stop-all": { prepare: () => seedAgents(), storage: { "phaseo.desktop.workspaceMode": "code", "phaseo.desktop.selectedTask": demoId("revoke"), "phaseo.desktop.rightPanel": "agents" }, script: `[...document.querySelectorAll('section[aria-label="Agents"] button')].find(button => button.textContent.trim() === 'Stop all')?.click()` },
		"settings-mcp": { storage: { "phaseo.desktop.workspaceMode": "code" }, script: `(async () => { document.querySelector('[aria-label="Settings"]').click(); await new Promise(r => setTimeout(r, 500)); [...document.querySelectorAll('nav[aria-label="Settings sections"] button')].find(button => button.textContent.trim() === 'MCP servers')?.click(); await new Promise(r => setTimeout(r, 700)); document.querySelector('section[aria-label="MCP servers found in your agents"]')?.scrollIntoView({ block: "start" }); })()` },
		"settings-experimental": { storage: { "phaseo.desktop.workspaceMode": "code" }, script: `(async () => { document.querySelector('[aria-label="Settings"]').click(); await new Promise(r => setTimeout(r, 500)); [...document.querySelectorAll('nav[aria-label="Settings sections"] button')].find(button => button.textContent.trim() === 'Experimental')?.click(); })()` },
		"palette": { storage: { "phaseo.desktop.workspaceMode": "chat" }, script: `window.dispatchEvent(new KeyboardEvent('keydown', { key: 'k', ctrlKey: true }))` },
	};
	// Usage's Limits view on the rings' sample limits, and the foot of the month view (what got done and where it went).
	states["usage-limits"] = { storage: { ...states.rings.storage, "phaseo.desktop.usageView": "limits" }, script: `(async () => { for (let tries = 0; tries < 20 && !document.querySelector('[data-usage-page]'); tries++) { document.querySelector('aside button[aria-label="Usage"]')?.click(); await new Promise(resolve => setTimeout(resolve, 250)); } await new Promise(resolve => setTimeout(resolve, 1500)); })()` };
	states["usage-foot"] = { storage: { "phaseo.desktop.workspaceMode": "code", "phaseo.desktop.usagePeriod": "30d", "phaseo.desktop.usageView": "cost" }, script: `(async () => { document.querySelector('aside button[aria-label="Usage"]')?.click(); await new Promise(resolve => setTimeout(resolve, 1200)); document.querySelector('[data-usage-page] [data-slot="scroll-area-viewport"]')?.scrollTo(0, 100000); })()` };
	// Chat polish: Ask in side chat, Connect a provider, send and next, big files and Add to chat.
	const wait = "const wait = ms => new Promise(r => setTimeout(r, ms));";
	const selectReply = "const node = document.querySelector('[data-quote] p'); const range = document.createRange(); range.selectNodeContents(node); getSelection().removeAllRanges(); getSelection().addRange(range);";
	const clickText = text => `[...document.querySelectorAll('button')].find(button => button.textContent.trim() === ${javascriptLiteral(text)})?.click();`;
	const bigFile = path.join(profile, "session-recording.mov");
	writeFileSync(bigFile, Buffer.alloc(11 * 1024 * 1024));
	Object.assign(states, {
		"ask-side-chat": { storage: { "phaseo.desktop.workspaceMode": "chat", "phaseo.desktop.selectedTask": demoId("pricing") }, script: `(async () => { ${wait} await wait(300); ${selectReply} await wait(300); })()` },
		"ask-side-chat-open": { storage: { "phaseo.desktop.workspaceMode": "chat", "phaseo.desktop.selectedTask": demoId("pricing") }, script: `(async () => { ${wait} await wait(300); ${selectReply} await wait(300); ${clickText("Ask in side chat")} await wait(1800); document.execCommand("insertText", false, "Does that include cached input?"); await wait(300); })()` },
		"model-search-none": { storage: { "phaseo.desktop.workspaceMode": "chat" }, script: `(async () => { document.querySelector('[aria-label="Choose model"]').click(); await new Promise(r => setTimeout(r, 400)); const input = document.querySelector('[aria-label="Search models"]'); const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set; set.call(input, 'zzqx'); input.dispatchEvent(new Event('input', { bubbles: true })); })()` },
		"shortcut-send-next": { storage: { "phaseo.desktop.workspaceMode": "code" }, script: `(async () => { ${wait} document.querySelector('[aria-label="Settings"]').click(); await wait(800); ${clickText("Keyboard shortcuts")} await wait(800); const input = document.querySelector('[aria-label="Search keybindings"]'); const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set; set.call(input, 'send'); input.dispatchEvent(new Event('input', { bubbles: true })); await wait(400); })()` },
		"file-add-to-chat": { storage: { "phaseo.desktop.workspaceMode": "code", "phaseo.desktop.selectedTask": demoId("ci") }, script: `(async () => { ${wait} window.dispatchEvent(new CustomEvent("phaseo:open-project-file", { detail: { projectId: "phaseo", path: "src/usage.ts" } })); await wait(1500); document.querySelector('button[aria-label="Add to chat"]')?.click(); await wait(500); })()` },
		"file-tree-menu": { storage: { "phaseo.desktop.workspaceMode": "code", "phaseo.desktop.selectedTask": demoId("ci") }, script: `(async () => { ${wait} window.dispatchEvent(new CustomEvent("phaseo:open-project-file", { detail: { projectId: "phaseo", path: "src/usage.ts" } })); await wait(1500); const row = document.querySelector('[role=treeitem][title="README.md"]'); const r = row.getBoundingClientRect(); row.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, button: 2, clientX: r.x + 30, clientY: r.y + r.height / 2 })); await wait(500); })()` },
		"image-add-to-chat": { storage: { "phaseo.desktop.workspaceMode": "chat", "phaseo.desktop.selectedTask": demoId("chart") }, script: `(async () => { ${wait} await wait(500); document.querySelector('button[aria-label^="Open image"]')?.click(); await wait(600); })()` },
		"big-file-chat": { storage: { "phaseo.desktop.workspaceMode": "chat", "phaseo.desktop.selectedTask": demoId("pricing") }, script: `(async () => { ${wait} await wait(300); window.dispatchEvent(new CustomEvent("phaseo:composer-attach", { detail: { files: [new File([new Uint8Array(11 * 1024 * 1024)], "session-recording.mov")] } })); await wait(800); })()` },
		"big-file-code": { pick: [bigFile], storage: { "phaseo.desktop.workspaceMode": "code", "phaseo.desktop.selectedTask": demoId("ci") }, script: `(async () => { ${wait} await wait(300); document.querySelector('button[aria-label="Attach files"]').click(); await wait(1200); document.execCommand("insertText", false, " What happens in the first minute?"); await wait(300); })()` },
	});
	// Captures never read real subscriptions: limits count as just checked with none found, so the rings stay idle.
	// The first page may already have started a check; one reload with this in place leaves nothing in flight.
	const noLimits = { "phaseo.desktop.usageLimits": { checkedAt: Date.now(), statuses: {}, hubs: [], snapshots: {} } };
	await run(`localStorage.setItem("phaseo.desktop.usageLimits", ${JSON.stringify(JSON.stringify(noLimits["phaseo.desktop.usageLimits"]))});`);
	window.webContents.reload();
	await new Promise(resolve => window.webContents.once("did-finish-load", resolve));
	for (const [name, state] of Object.entries(states)) {
		if (only.length && !only.includes(name)) continue;
		// What workspace rules hide (from /v1/models/me), only in the states that show it.
		replace("workspace:model-access", () => state.access);
		picks.splice(0, picks.length, ...state.pick ?? []);
		if (state.prepare) await state.prepare();
		await run(`localStorage.clear(); ${Object.entries({ ...noLimits, ...state.storage }).map(([key, value]) => `localStorage.setItem(${JSON.stringify(key)}, ${JSON.stringify(JSON.stringify(value))});`).join(" ")}`);
		window.webContents.reload();
		await new Promise(resolve => window.webContents.once("did-finish-load", resolve));
		await settle(1400);
		if (state.script) { await run(state.script); await settle(); }
		if (state.hover) {
			const point = await run(`(() => { const r = document.querySelector(${javascriptLiteral(state.hover)}).getBoundingClientRect(); return { x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2) }; })()`);
			window.focus(); window.webContents.focus();
			window.webContents.sendInputEvent({ type: "mouseMove", x: point.x - 30, y: point.y });
			await settle(200);
			window.webContents.sendInputEvent({ type: "mouseMove", ...point });
			await settle(600);
		}
		if (state.inspect) console.log(name, await run(state.inspect));
		writeFileSync(path.join(out, `${name}-${theme}.png`), (await window.webContents.capturePage()).toPNG());
		console.log("captured", name);
	}
	app.exit(0);
});
