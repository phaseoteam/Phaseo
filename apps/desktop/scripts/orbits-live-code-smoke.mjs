// A live Orbit run on code and workers, on the person's own Claude Code login: a throwaway git project with a small bug,
// one Orbit asked to fix it through a worker in its own worktree. Checks that a worker starts in a worktree, makes the
// change, and that its result wakes the Orbit, which updates its plan and reports. Local only: no pull requests.
// Usage: pnpm run build && electron scripts/orbits-live-code-smoke.mjs [--model=<id or name fragment>]
import { app, BrowserWindow } from "electron";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { tmpdir } from "node:os";
import path from "node:path";

const profile = realpathSync.native(mkdtempSync(path.join(tmpdir(), "phaseo-orbits-code-")));
app.setPath("userData", profile);
const wanted = (process.argv.find(value => value.startsWith("--model="))?.slice(8) ?? "haiku").toLowerCase();

// The project: a git repo whose formatPrice is wrong.
const project = path.join(profile, "shop");
mkdirSync(project);
const buggy = "export function formatPrice(cents) {\n\treturn \"$\" + cents / 10;\n}\n";
writeFileSync(path.join(project, "price.js"), buggy);
writeFileSync(path.join(project, "package.json"), JSON.stringify({ name: "shop", type: "module", private: true }, null, 2) + "\n");
const git = (...args) => execFileSync("git", args, { cwd: project, encoding: "utf8" });
git("init", "-q", "-b", "main"); git("config", "user.email", "orbits-live@example.invalid"); git("config", "user.name", "Orbits live test"); git("add", "."); git("commit", "-q", "-m", "Shop");
mkdirSync(path.join(profile, "workspace"));
const db = new DatabaseSync(path.join(profile, "workspace", "workspace.sqlite"));
db.exec("CREATE TABLE projects (id TEXT PRIMARY KEY, data TEXT NOT NULL)");
db.prepare("INSERT INTO projects VALUES (?, ?)").run("shop", JSON.stringify({ id: "shop", name: "Shop", directory: project, createdAt: new Date().toISOString() }));
db.close();

const output = path.resolve("../../output/orbits-live-code");
mkdirSync(output, { recursive: true });
const log = (...values) => console.log(`[${new Date().toISOString().slice(11, 19)}]`, ...values);
const deadline = setTimeout(() => { console.error("ORBITS_LIVE_CODE timed out"); app.exit(1); }, 20 * 60_000);

await import("../dist/main/index.mjs");
app.whenReady().then(async () => {
	const window = BrowserWindow.getAllWindows()[0] ?? await new Promise(resolve => app.once("browser-window-created", (_event, value) => resolve(value)));
	window.webContents.setBackgroundThrottling(false);
	if (window.webContents.isLoading()) await new Promise(resolve => window.webContents.once("did-finish-load", resolve));
	const run = code => window.webContents.executeJavaScript(code);
	const api = "window.phaseoDesktop.workspace";
	const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
	const task = id => run(`${api}.task(${JSON.stringify(id)})`);
	const overview = () => run(`${api}.overview()`);
	const orbitNow = async id => (await run(`${api}.orbits()`)).find(value => value.id === id);
	const results = [];
	const check = (name, ok, detail = "") => { results.push({ name, ok, detail }); log(ok ? "PASS" : "FAIL", name, detail); };
	const lines = (messages, from = 0) => messages.slice(from).map(message => `${message.role}${message.sourceTaskId ? " (worker result)" : ""}: ${(message.text ?? "").slice(0, 700)}`).join("\n");
	try {
		const models = await run(`${api}.models("claude")`);
		const list = Array.isArray(models) ? models : models.models ?? [];
		const model = list.find(value => value.id.toLowerCase() === wanted) ?? list.find(value => `${value.id} ${value.name}`.toLowerCase().includes(wanted));
		if (!model) throw new Error(`No Claude model matching ${wanted}`);
		log("Using", model.id, "project", project);

		await run(`${api}.orbit(${JSON.stringify({ type: "create", name: "Builder", avatar: { kind: "icon", icon: "wrench", color: "orange" }, projectId: "shop", lead: { harness: "claude", model: model.id } })})`);
		const orbit = (await run(`${api}.orbits()`)).find(value => value.name === "Builder");
		log("Orbit", orbit.id, "home chat", orbit.homeTaskId);

		const start = (await task(orbit.homeTaskId)).messages.length;
		await run(`${api}.command(${JSON.stringify({ type: "send", id: orbit.homeTaskId, text: "Your job: look after the Shop project's code. First task: formatPrice in price.js is wrong, formatPrice(1250) should return \"$12.50\" (always two decimals). Hand the fix to a worker in its own worktree, don't edit it yourself. Keep it to that one change and no pull request. Track it on your plan, and when the worker reports back, check its result and tell me in one or two sentences what changed." })})`);

		// Wait until a worker has finished and the Orbit has had its turn on the result.
		const begin = Date.now();
		let worker, home, reported = false;
		while (Date.now() - begin < 15 * 60_000) {
			const state = await overview();
			const children = state.tasks.filter(value => value.delegation?.parentTaskId === orbit.homeTaskId);
			worker = children[0];
			home = await task(orbit.homeTaskId);
			const resultIndex = home.messages.findIndex(message => message.sourceTaskId || message.sourceTaskIds?.length);
			if (worker && resultIndex >= 0 && home.status !== "running" && !home.queue?.length && home.messages.slice(resultIndex + 1).some(message => message.role === "assistant")) { reported = true; break; }
			if (!worker && home.status !== "running" && home.messages.length > start + 1 && Date.now() - begin > 120_000) break;
			await sleep(2000);
		}
		log(`After ${Math.round((Date.now() - begin) / 1000)}s. Orbit chat:\n` + lines(home.messages, start));

		check("started a worker", Boolean(worker), worker ? `${worker.title} (${worker.harness} ${worker.model})` : "no delegated thread");
		const state = await overview();
		const workerProject = worker && state.projects.find(value => value.id === worker.projectId);
		check("worker in its own worktree", Boolean(workerProject?.worktree?.sourceProjectId === "shop"), workerProject ? `${workerProject.directory} (${workerProject.worktree?.branch ?? "not a worktree"})` : "");
		if (worker) {
			const full = await task(worker.id);
			log("Worker chat:\n" + lines(full.messages));
			check("worker finished", full.status === "completed", full.status);
		}
		const file = workerProject && path.join(workerProject.directory, "price.js");
		let value = "";
		if (file && existsSync(file)) {
			try { value = execFileSync(process.platform === "win32" ? "node.exe" : "node", ["--input-type=module", "-e", `import { formatPrice } from ${JSON.stringify("file:///" + file.replaceAll("\\", "/"))}; process.stdout.write(String(formatPrice(1250)) + "|" + String(formatPrice(5)) + "|" + String(formatPrice(100)));`], { encoding: "utf8" }); } catch (error) { value = `error: ${error.message.slice(0, 200)}`; }
		}
		check("the change works", value === "$12.50|$0.05|$1.00", value || "no file");
		check("left the main checkout alone", readFileSync(path.join(project, "price.js"), "utf8") === buggy);
		check("woken by the worker's result and reported", reported);
		const orbitState = await orbitNow(orbit.id);
		check("tracked it on its plan", orbitState.plan.some(item => item.threadId === worker?.id || item.status === "done"), JSON.stringify(orbitState.plan.map(item => ({ title: item.title, status: item.status, threadId: item.threadId }))));
		check("saved its job", Boolean(orbitState.goal), orbitState.goal.slice(0, 160));

		const failed = results.filter(result => !result.ok);
		writeFileSync(path.join(output, "result.json"), JSON.stringify({ model: model.id, results, orbit: orbitState, home, worker: worker && await task(worker.id) }, null, 2));
		log(`ORBITS_LIVE_CODE ${failed.length ? "FAILED" : "PASSED"}: ${results.length - failed.length}/${results.length}. Profile ${profile}`);
		clearTimeout(deadline);
		app.exit(failed.length ? 1 : 0);
	} catch (error) {
		console.error("ORBITS_LIVE_CODE error", error);
		clearTimeout(deadline);
		app.exit(1);
	}
});
