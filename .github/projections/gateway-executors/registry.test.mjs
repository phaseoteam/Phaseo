import assert from "node:assert/strict";
import test from "node:test";
import { extractGateway, registry } from "./registry.mjs";

function extract(binding, alias = "venice") {
	const source = `
		import { executor as decide } from "./venice/decisions";
		throw new Error("Never execute registry code");
		export const EXECUTORS_BY_PROVIDER = { venice: { ${binding} } };
	`;
	const aliases = `const PROVIDER_ID_ALIASES = new Map([["old", "${alias}"]]);`;
	return extractGateway(path => path === registry ? source : aliases).entities;
}

test("one row per capability, resolving the imported symbol without executing it", () => {
	const [route, alias] = extract('"decisions.make": decide');
	assert.equal(route.id, "executor:venice/decisions.make");
	assert.equal(route.data.signature, "./venice/decisions#executor");
	assert.equal(alias.id, "alias:old");
	assert.equal(alias.data.signature, "venice");
	assert.equal(extract("", "replacement")[0].data.signature, "replacement");
});

test("rejects unknown bindings and unsupported spreads instead of losing rows", () => {
	assert.throws(() => extract("chat: missing"), /Unknown executor/);
	assert.throws(() => extract("...other"), /Unsupported executor/);
});
