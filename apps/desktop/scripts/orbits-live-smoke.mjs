// A live Orbit run on the person's own Claude Code login (no fixtures): a throwaway profile, one Orbit on a cheap model,
// a stdio mail server that belongs to it, and a real alert. Spends a few Claude turns.
// Usage: pnpm run build && electron scripts/orbits-live-smoke.mjs [--model=<id or name fragment>]
import { app, BrowserWindow } from "electron";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const profile = realpathSync.native(mkdtempSync(path.join(tmpdir(), "phaseo-orbits-live-")));
app.setPath("userData", profile);
const wanted = (process.argv.find(value => value.startsWith("--model="))?.slice(8) ?? "haiku").toLowerCase();
const mailFile = path.join(profile, "inbox.json");
writeFileSync(mailFile, "[]");
const node = execFileSync(process.platform === "win32" ? "where" : "which", ["node"], { encoding: "utf8" }).split(/\r?\n/)[0].trim();
const server = fileURLToPath(new URL("./fixtures/liveInboxMcpServer.mjs", import.meta.url));
const output = path.resolve("../../output/orbits-live");
mkdirSync(output, { recursive: true });
const log = (...values) => console.log(`[${new Date().toISOString().slice(11, 19)}]`, ...values);
const deadline = setTimeout(() => { console.error("ORBITS_LIVE timed out"); app.exit(1); }, 15 * 60_000);

await import("../dist/main/index.mjs");
app.whenReady().then(async () => {
	const window = BrowserWindow.getAllWindows()[0] ?? await new Promise(resolve => app.once("browser-window-created", (_event, value) => resolve(value)));
	window.webContents.setBackgroundThrottling(false);
	if (window.webContents.isLoading()) await new Promise(resolve => window.webContents.once("did-finish-load", resolve));
	const run = code => window.webContents.executeJavaScript(code);
	const api = "window.phaseoDesktop.workspace";
	const orbitNow = async id => (await run(`${api}.orbits()`)).find(value => value.id === id);
	const task = id => run(`${api}.task(${JSON.stringify(id)})`);
	const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
	/** Waits until the home chat has finished a turn that started after `count` messages. */
	const settled = async (id, count, limit = 300_000) => {
		const start = Date.now();
		while (Date.now() - start < limit) {
			const value = await task(id);
			if (value.messages.length > count && value.status !== "running" && !value.queue?.length) return value;
			await sleep(1000);
		}
		throw new Error(`No reply within ${limit / 1000}s`);
	};
	const replies = (value, from) => value.messages.slice(from).map(message => `${message.role}: ${(message.text ?? "").slice(0, 600)}`).join("\n");
	const results = [];
	const check = (name, ok, detail = "") => { results.push({ name, ok, detail }); log(ok ? "PASS" : "FAIL", name, detail); };
	try {
		const models = await run(`${api}.models("claude")`);
		const list = Array.isArray(models) ? models : models.models ?? [];
		log("Claude models:", list.map(model => model.id).join(", "));
		const model = list.find(value => value.id.toLowerCase() === wanted) ?? list.find(value => `${value.id} ${value.name}`.toLowerCase().includes(wanted));
		if (!model) throw new Error(`No Claude model matching ${wanted}`);
		log("Using", model.id, model.name);

		const created = await run(`${api}.orbit(${JSON.stringify({ type: "create", name: "Postie", avatar: { kind: "icon", icon: "mail", color: "blue" }, lead: { harness: "claude", model: model.id } })})`);
		const orbit = (created.orbits ?? created).find?.(value => value.name === "Postie") ?? (await run(`${api}.orbits()`)).find(value => value.name === "Postie");
		log("Orbit", orbit.id, "home chat", orbit.homeTaskId);
		await run(`${api}.mcp(${JSON.stringify({ type: "save", connection: { id: randomUUID(), name: "mail", orbitId: orbit.id, enabled: true, transport: "stdio", executable: node, arguments: [server, mailFile] } })})`);

		// 1. The job, from the first message.
		let before = (await task(orbit.homeTaskId)).messages.length;
		await run(`${api}.command(${JSON.stringify({ type: "send", id: orbit.homeTaskId, text: "Your job: look after my inbox, which is the \"mail\" MCP server you're connected to. Watch it so you're told when new mail arrives, and whenever it does, read it with the server's tools and tell me here in one line who it's from and what it wants. Nothing has arrived yet, so just set yourself up and confirm in one sentence." })})`);
		let home = await settled(orbit.homeTaskId, before);
		log("Turn 1:\n" + replies(home, before));
		let state = await orbitNow(orbit.id);
		check("saved its job", Boolean(state.goal), state.goal.slice(0, 160));
		check("watches the inbox resource", (state.watches ?? []).some(watch => watch.kind === "resource" && watch.uri === "mail://inbox/unread"), JSON.stringify(state.watches ?? []));
		await sleep(3000);
		state = await orbitNow(orbit.id);
		check("server listening", Object.values(state.watchStatus ?? {}).some(value => value.state === "connected"), JSON.stringify(state.watchStatus ?? {}));

		// 2. A real alert: new mail arrives.
		before = (await task(orbit.homeTaskId)).messages.length;
		writeFileSync(mailFile, JSON.stringify([{ from: "Dana at Acme Billing", subject: "Invoice 4471 overdue", body: "Hi, invoice 4471 for $1,240.00 was due on 1 December. Could you confirm when it will be paid?" }]));
		log("Mail delivered; waiting for the alert to wake the Orbit");
		const woke = Date.now();
		home = await settled(orbit.homeTaskId, before, 180_000).catch(() => undefined) ?? await task(orbit.homeTaskId);
		const turn2 = replies(home, before);
		log(`Turn 2 (${Math.round((Date.now() - woke) / 1000)}s after the mail):\n` + turn2);
		check("woken by the alert", home.messages.length > before);
		check("read and summarised the mail", /4471|acme|dana/i.test(turn2) && /overdue|invoice|paid/i.test(turn2));

		// 3. Customising by asking, and a request with options.
		before = home.messages.length;
		await run(`${api}.command(${JSON.stringify({ type: "send", id: orbit.homeTaskId, text: "Use a 📬 as your picture please. Then ask me, as a request with options, whether to pay the invoice now or next week." })})`);
		home = await settled(orbit.homeTaskId, before);
		log("Turn 3:\n" + replies(home, before));
		state = await orbitNow(orbit.id);
		check("changed its picture by asking", state.avatar?.kind === "emoji" && state.avatar.emoji === "📬", JSON.stringify(state.avatar));
		const request = state.requests.find(value => value.status === "open");
		check("asked a request with options", Boolean(request?.options?.length), JSON.stringify(request ?? null).slice(0, 300));

		// 4. Answering the request wakes it.
		if (request) {
			before = home.messages.length;
			await run(`${api}.orbit(${JSON.stringify({ type: "answer", id: orbit.id, requestId: request.id, answer: request.options[0] })})`);
			home = await settled(orbit.homeTaskId, before);
			const turn4 = replies(home, before);
			log("Turn 4:\n" + turn4);
			check("picked up the answer", home.messages.length > before);
		}

		const failed = results.filter(value => !value.ok);
		writeFileSync(path.join(output, "result.json"), JSON.stringify({ model: model.id, results, orbit: await orbitNow(orbit.id), home: await task(orbit.homeTaskId) }, null, 2));
		await window.webContents.capturePage().then(image => writeFileSync(path.join(output, "window.png"), image.toPNG())).catch(() => undefined);
		log(`ORBITS_LIVE ${failed.length ? "FAILED" : "PASSED"}: ${results.length - failed.length}/${results.length}. Profile ${profile}`);
		clearTimeout(deadline);
		app.exit(failed.length ? 1 : 0);
	} catch (error) {
		console.error("ORBITS_LIVE error", error);
		clearTimeout(deadline);
		app.exit(1);
	}
});
