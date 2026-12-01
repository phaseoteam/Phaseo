import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { chunkOf, isChunkId, mergeChunk, messageBootstrapScript, messagePrefetchSource, pickChunk } from "./messageChunks";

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
		for (const source of [messageBootstrapScript("en-GB"), messagePrefetchSource("Catalogue.models")]) {
			expect(source).not.toContain("</");
			expect(source).not.toContain("<!--");
			expect(() => new Function(source)).not.toThrow();
		}
	});

	it("escape values that could end the script element or a line", () => {
		const source = messagePrefetchSource("x</script><script>alert(1)</script>&\u2028");
		expect(source.slice(source.indexOf(".need("))).not.toMatch(/[<>&\u2028]/);
		expect(() => new Function("self", "__phaseoMessages", source)).not.toThrow();
		expect(messageBootstrapScript("en-GB</script>")).not.toContain("</script>");
	});

	it("fetch each chunk once through the bootstrap global", async () => {
		const requested: string[] = [];
		const scope = { fetch: async (url: string) => { requested.push(url); return { ok: true, json: async () => ({ url }) }; } } as Record<string, unknown>;
		scope.self = scope;
		new Function("self", "fetch", messageBootstrapScript("fr-FR"))(scope, scope.fetch);
		const need = (chunk: string) => new Function("self", "__phaseoMessages", messagePrefetchSource(chunk))(scope, scope.__phaseoMessages);
		need("Catalogue.models");
		need("Catalogue.models");
		need("Auth");
		expect(requested).toHaveLength(2);
		expect(requested[0]).toMatch(/^\/api\/i18n\/fr-FR\/Catalogue\.models\?v=/);
		await expect((scope.__phaseoMessages as { requests: Record<string, Promise<unknown>> }).requests.Auth).resolves.toEqual({ url: requested[1] });
	});
});
