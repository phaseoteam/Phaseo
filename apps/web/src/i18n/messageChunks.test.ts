import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { chunkOf, isChunkId, mergeChunk, messageBootstrapScript, messageInlineSource, pickChunk } from "./messageChunks";

describe("chunkOf", () => {
	it("splits large namespaces by their second-level key", () => {
		expect(chunkOf("Catalogue.models")).toBe("Catalogue.models");
		expect(chunkOf("Catalogue.models.table.title")).toBe("Catalogue.models");
		expect(chunkOf("SettingsUI.keys.create")).toBe("SettingsUI.keys");
	});

	it("keeps small namespaces whole", () => {
		expect(chunkOf("Auth.shared.email")).toBe("Auth");
		expect(chunkOf("CookieConsent")).toBe("CookieConsent");
	});

	it("cannot name a chunk for a whole split namespace", () => {
		expect(chunkOf("SettingsUI")).toBeNull();
		expect(chunkOf("Common")).toBeNull();
	});
});

describe("pickChunk and mergeChunk", () => {
	const catalogue = { Auth: { a: "A" }, Catalogue: { models: { title: "Models" }, rankings: { title: "Rankings" } } };

	it("picks one chunk or a whole namespace", () => {
		expect(pickChunk(catalogue, "Catalogue.models")).toEqual({ title: "Models" });
		expect(pickChunk(catalogue, "Catalogue")).toEqual(catalogue.Catalogue);
		expect(pickChunk(catalogue, "Auth")).toEqual({ a: "A" });
		expect(pickChunk(catalogue, "Catalogue.missing")).toBeUndefined();
		expect(pickChunk(catalogue, "Auth.a")).toBeUndefined();
		expect(pickChunk(catalogue, "toString")).toBeUndefined();
	});

	it("fills a browser tree in place and keeps objects translators already hold", () => {
		const tree: Record<string, unknown> = { Catalogue: {} };
		const namespace = tree.Catalogue;
		mergeChunk(tree, "Catalogue.models", { title: "Models" });
		const models = (tree.Catalogue as Record<string, unknown>).models;
		mergeChunk(tree, "Catalogue", catalogue.Catalogue);
		expect(tree.Catalogue).toBe(namespace);
		expect((tree.Catalogue as Record<string, unknown>).models).toBe(models);
		expect((tree.Catalogue as Record<string, unknown>).rankings).toEqual({ title: "Rankings" });
		mergeChunk(tree, "Auth", { a: "A" });
		expect(tree.Auth).toEqual({ a: "A" });
	});
});

describe("chunk ids", () => {
	it("accepts every chunk of the shipped English catalogue and rejects paths", () => {
		const dir = path.join(__dirname, "../../messages/en-GB");
		for (const file of ["common", "site", "catalogue", "content", "product"]) {
			const namespace = JSON.parse(fs.readFileSync(path.join(dir, `${file}.json`), "utf8")) as Record<string, unknown>;
			for (const key of Object.keys(namespace)) expect(isChunkId(`X.${key}`), key).toBe(true);
		}
		const settings = JSON.parse(fs.readFileSync(path.join(dir, "settings-ui.json"), "utf8")) as Record<string, unknown>;
		for (const key of Object.keys(settings)) expect(isChunkId(`SettingsUI.${key.split(".")[0]}`), key).toBe(true);
		expect(isChunkId("../secrets")).toBe(false);
		expect(isChunkId("a.b.c")).toBe(false);
	});
});

describe("stream scripts", () => {
	it("are plain statements that cannot close the script element", () => {
		for (const source of [messageBootstrapScript("en-GB"), messageInlineSource("Catalogue.models", { title: "</script><!--" })]) {
			expect(source).not.toContain("</");
			expect(source).not.toContain("<!--");
			expect(() => new Function(source)).not.toThrow();
		}
	});

	it("escape values that could end the script element or a line", () => {
		const source = messageInlineSource("x</script><script>alert(1)</script>&\u2028", { a: "</script>&\u2028\u2029" });
		expect(source.slice(source.indexOf(".put("))).not.toMatch(/[<>&\u2028\u2029]/);
		expect(() => new Function("self", "__phaseoMessages", source)).not.toThrow();
		expect(messageBootstrapScript("en-GB</script>")).not.toContain("</script>");
	});

	it("hand over the page's chunks and fetch any other chunk once", async () => {
		const requested: string[] = [];
		const scope = { fetch: async (url: string) => { requested.push(url); return { ok: true, json: async () => ({ url }) }; } } as Record<string, unknown>;
		scope.self = scope;
		new Function("self", "fetch", messageBootstrapScript("fr-FR"))(scope, scope.fetch);
		const prefetch = scope.__phaseoMessages as { values: Record<string, unknown>; need: (chunk: string) => Promise<unknown> };
		new Function("self", "__phaseoMessages", messageInlineSource("Catalogue.models", { title: "Modèles" }))(scope, prefetch);
		expect(prefetch.values["Catalogue.models"]).toEqual({ title: "Modèles" });
		await expect(prefetch.need("Catalogue.models")).resolves.toEqual({ title: "Modèles" });
		void prefetch.need("Auth");
		void prefetch.need("Auth");
		expect(requested).toHaveLength(1);
		expect(requested[0]).toMatch(/^\/api\/i18n\/fr-FR\/Auth\?v=/);
	});
});
