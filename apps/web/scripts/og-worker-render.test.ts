import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { expect, it } from "vitest";
import { inlineVercelOgFont } from "../vite/plugins";

it("renders a real PNG in workerd with nodejs_compat, including a second request", async () => {
	const og = path.dirname(createRequire(import.meta.url).resolve("@vercel/og"));
	const edge = path.join(og, "index.edge.js");
	const source = readFileSync(edge, "utf8");
	const plugin = inlineVercelOgFont();
	const transform = plugin.transform;
	if (typeof transform !== "function") throw new Error("OG plugin must expose a transform");
	const context = { error(message: string) { throw new Error(message); } } as unknown as ThisParameterType<typeof transform>;
	const result = await transform.call(context, source, edge);
	if (!result || typeof result === "string") throw new Error("OG edge bundle was not transformed");
	const modules: Record<string, { type: "esm" | "wasm"; contents: string | Uint8Array }> = {};
	// Load the compiled WASM modules the same way Cloudflare's Vite plugin does.
	const code = result.code.replace(/import (phaseoHarfBuzz\w+) from ("[^"\n]+");/g, (_match, variable: string, literal: string) => {
		const file = JSON.parse(literal).replace(/\?module$/, "");
		const name = variable + ".wasm";
		modules[name] = { type: "wasm", contents: readFileSync(file) };
		return `import ${variable} from "./${name}";`;
	}).replaceAll(".wasm?module", ".wasm");
	modules["og.mjs"] = { type: "esm", contents: code };
	for (const name of ["yoga.wasm", "resvg.wasm"]) modules[name] = { type: "wasm", contents: readFileSync(path.join(og, name)) };
	modules["worker.mjs"] = { type: "esm", contents: `export default { async fetch() {
		const { ImageResponse } = await import("./og.mjs");
		const image = new ImageResponse({ type: "div", props: { style: { display: "flex", fontFamily: "geist" }, children: "Phaseo Grok 5" } }, { width: 1200, height: 630 });
		return new Response(await image.arrayBuffer());
	} }` };
	// Use the actual Miniflare dependency of the Cloudflare Vite plugin (not
	// a different Worker runtime/version, nor a mocked Node image renderer).
	const require = createRequire(import.meta.resolve("@cloudflare/vite-plugin"));
	const { Miniflare } = await import(pathToFileURL(require.resolve("miniflare")).href);
	const worker = new Miniflare({ workers: [{ config: {
		name: "og-test", compatibilityDate: "2026-10-20", compatibilityFlags: ["nodejs_compat"],
		manifest: { mainModule: "worker.mjs", modulesRoot: og, modules },
	} }] });
	try {
		for (let i = 0; i < 2; i++) {
			const response = await worker.dispatchFetch("http://example.test/");
			expect(response.status).toBe(200);
			const bytes = Buffer.from(await response.arrayBuffer());
			expect(bytes.subarray(0, 8).toString("hex")).toBe("89504e470d0a1a0a");
			expect([bytes.readUInt32BE(16), bytes.readUInt32BE(20)]).toEqual([1200, 630]);
		}
	} finally { await worker.dispose(); }
}, 30_000);
