// Wrangler's default bundle folds dynamic imports into one file. Keep the
// original module boundaries in workerd without fetching code over the network.
import { readdir, unlink } from "node:fs/promises";
import { rolldown } from "rolldown";

const target = process.argv[2];
if (!["global", "staging", "eu", "us"].includes(target)) throw Error("Unknown gateway build target");
const dir = `dist/gateway/${target}`;
// Group common dependencies by their callers. Give smaller surfaces first
// choice so an internal probe or a relay never pulls in the entire text pipeline.
const surfaces = [
	["relay", "src/core/realtime-relay-durable-object.ts", 750_000],
	["internal", "src/routes/internal/index.ts", 1_800_000],
	["inference", "src/routes/v1/data/index.ts", 2_750_000],
];
const merge = { entriesAware: true, entriesAwareMergeThreshold: 20_000 };
const bundle = await rolldown({
	input: "src/index.ts",
	tsconfig: "./tsconfig.json",
	platform: "browser",
	resolve: { conditionNames: ["workerd", "worker", "browser", "import", "default"] },
	external: ["cloudflare:workers", "node:async_hooks"],
	onLog(level, log, report) {
		// A few modules are shared by both static and lazy callers.
		if (log.code === "INEFFECTIVE_DYNAMIC_IMPORT") return;
		if (log.code === "UNRESOLVED_IMPORT") throw Error(log.message);
		report(level, log);
	},
});

try {
	const { output } = await bundle.write({
		dir,
		format: "esm",
		minify: true,
		strictExecutionOrder: true,
		chunkFileNames: "chunks/[hash].js",
		codeSplitting: {
			groups: [
				{ name: "startup", tags: ["$initial"], priority: 10 },
				// Merge small modules with similar callers, preserving lazy entry points.
				...surfaces.map(([name, path], index) => ({
					name,
					test: id => id.replaceAll("\\", "/").endsWith("/" + path),
					priority: surfaces.length - index,
					...merge,
				})),
				{ name: "lazy", ...merge },
			],
		},
	});

	const files = new Map(output.map(file => [file.fileName, file]));
	// Wrangler uploads every matching file, including old hashes from local builds.
	for (const name of await readdir(`${dir}/chunks`)) {
		if (name.endsWith(".js") && !files.has("chunks/" + name)) await unlink(`${dir}/chunks/${name}`);
	}
	// Count shared dependencies once, stopping at each dynamic import.
	function staticBytes(entry) {
		const visited = new Set();
		function visit(name) {
			if (visited.has(name) || !files.has(name)) return 0;
			visited.add(name);
			const file = files.get(name);
			return Buffer.byteLength(file.code) + file.imports.reduce((sum, dep) => sum + visit(dep), 0);
		}
		return visit(entry);
	}
	const total = output.reduce((sum, file) => sum + Buffer.byteLength(file.code), 0);
	const initial = staticBytes("index.js");
	console.log(`Gateway ${target}: ${initial} startup bytes, ${total} bytes in ${files.size} modules`);
	if (!initial || initial > 225_000 || total > 5_150_000 || files.size > 125) {
		throw Error("Gateway bundle exceeds budget. Inspect static imports and chunk grouping before increasing limits.");
	}
	for (const [name, path, limit] of surfaces) {
		const chunk = output.find(file => file.moduleIds.some(id => id.replaceAll("\\", "/").endsWith("/" + path)));
		if (!chunk) throw Error("Missing gateway module " + path);
		const bytes = staticBytes(chunk.fileName);
		console.log(`${name}: ${bytes} statically reachable bytes`);
		if (bytes > limit) throw Error(`${name} exceeded its ${limit} byte budget`);
	}
} finally {
	await bundle.close();
}
