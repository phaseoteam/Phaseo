// Builds the GATEWAY_PROVIDER_KEYS secrets for the gateway deploy job.
//
// Usage: node apps/api/scripts/build-provider-key-bundle.mjs <secrets.env> [--target global|regional] [--discovery]
//
// <secrets.env> is the file the secrets action writes for the whole provider-keys path
// (KEY='value' per line). Only listed names are kept:
// - every target: src/runtime/provider-key-names.json
// - global (phaseo-gateway) only: src/runtime/provider-key-names.global.json
//
// A Cloudflare secret holds at most 5 KB, so the keys are packed into parts: GATEWAY_PROVIDER_KEYS,
// then GATEWAY_PROVIDER_KEYS_2 and _3. Each part is one text binding, and phaseo-gateway is close to
// its 200-binding limit, so MAX_PARTS caps how many a target may use. If a key from the shared list
// does not fit, the build fails: those keys have no secret of their own. A global-only key that does
// not fit is skipped with a warning; it is still served by its own Worker secret until that is deleted.
//
// When at least one key is set, each part is masked and exported to GITHUB_ENV; with none, nothing is
// exported, so the Worker keeps its current secrets. Only key names are ever printed, never values.
// The input file is deleted.

import { randomUUID } from "node:crypto";
import { appendFileSync, existsSync, readFileSync, rmSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const readNames = (file) => JSON.parse(readFileSync(join(here, "../src/runtime", file), "utf8"));
const sharedNames = readNames("provider-key-names.json");
const globalOnlyNames = readNames("provider-key-names.global.json");

export const PART_BINDINGS = ["GATEWAY_PROVIDER_KEYS", "GATEWAY_PROVIDER_KEYS_2", "GATEWAY_PROVIDER_KEYS_3"];

/** Cloudflare's limit is 5 KB per secret; stay a little under it. */
export const MAX_PART_BYTES = 4800;
export const DISCOVERY_PART_BYTES = 4990;

/**
 * Parts each target may use. Every part is one more binding on the Worker, so raise the global
 * figure only once the Worker has room (see apps/api/README.md, "Bundled provider keys").
 */
export const MAX_PARTS = { global: 1, regional: 1 };

export function parseDotenv(text) {
	const values = new Map();
	for (const line of text.split(/\r?\n/)) {
		const match = /^([A-Za-z_][A-Za-z0-9_]*)='(.*)'$/.exec(line);
		if (match) values.set(match[1], match[2]);
	}
	return values;
}

export function buildBundle(values, keyNames = sharedNames) {
	const bundle = {};
	for (const name of keyNames) {
		const value = values.get(name)?.trim();
		if (value) bundle[name] = value;
	}
	return bundle;
}

// Only the global cron uses these /gateway keys. Separate names keep them
// out of inference and avoid shadowing by legacy Worker bindings.
export function discoveryKeys(target, env) {
	if (target !== "global") return {};
	const keys = new Map([
		["DISCOVERY_ANTHROPIC_KEY", env.ANTHROPIC_API_KEY],
		["DISCOVERY_META_KEY", env.MODEL_API_KEY],
	]);
	return buildBundle(keys, keys.keys());
}

const jsonBytes = (object) => Buffer.byteLength(JSON.stringify(object), "utf8");

/**
 * Packs a bundle into at most maxParts objects of at most maxBytes of JSON each, first fit in the
 * bundle's order. Returns the parts and the names that did not fit.
 */
export function packParts(bundle, { maxParts, maxBytes = MAX_PART_BYTES }) {
	const parts = [];
	const skipped = [];
	for (const [name, value] of Object.entries(bundle)) {
		const fits = (part) => jsonBytes({ ...part, [name]: value }) <= maxBytes;
		const part = parts.find(fits);
		if (part) {
			part[name] = value;
		} else if (parts.length < maxParts && fits({})) {
			parts.push({ [name]: value });
		} else {
			skipped.push(name);
		}
	}
	return { parts, skipped };
}

export function namesForTarget(target) {
	if (target === "global") return [...sharedNames, ...globalOnlyNames.filter((name) => !sharedNames.includes(name))];
	if (target === "regional") return [...sharedNames];
	throw new Error(`unknown target "${target}" (use global or regional)`);
}

function parseArgs(argv) {
	const args = [...argv];
	let target = "regional";
	const targetIndex = args.indexOf("--target");
	if (targetIndex !== -1) {
		target = args[targetIndex + 1];
		args.splice(targetIndex, 2);
	}
	return { input: args[0], target };
}

function main() {
	const { input, target } = parseArgs(process.argv.slice(2));
	if (!input) throw new Error("usage: build-provider-key-bundle.mjs <secrets.env> [--target global|regional]");
	const names = namesForTarget(target);
	let values = new Map();
	try {
		if (existsSync(input)) values = parseDotenv(readFileSync(input, "utf8"));
	} finally {
		rmSync(input, { force: true });
	}

	const discovery = process.argv.includes("--discovery") ? discoveryKeys(target, process.env) : {};
	const bundle = { ...discovery, ...buildBundle(values, names) };
	const present = Object.keys(bundle).filter(name => names.includes(name));
	const missing = names.filter((name) => !present.includes(name));
	console.log(`Target: ${target}. Provider keys found: ${present.length} of ${names.length}${present.length ? ` (${present.join(", ")})` : ""}`);
	if (missing.length) console.log(`Not set (skipped): ${missing.join(", ")}`);
	if (Object.keys(bundle).length === 0) {
		console.log("No provider keys set; GATEWAY_PROVIDER_KEYS is left unchanged on the Worker.");
		return;
	}

	const maxBytes = Object.keys(discovery).length ? DISCOVERY_PART_BYTES : MAX_PART_BYTES;
	const { parts, skipped } = packParts(bundle, { maxParts: MAX_PARTS[target], maxBytes });
	const skippedShared = skipped.filter((name) => sharedNames.includes(name) || Object.hasOwn(discovery, name));
	if (skippedShared.length) {
		throw new Error(
			`These provider keys did not fit in ${MAX_PARTS[target]} part(s) of ${maxBytes} bytes and have no secret of their own: ${skippedShared.join(", ")}. Raise MAX_PARTS.${target} in this script if the Worker has room for another binding.`,
		);
	}
	if (skipped.length) {
		process.stdout.write(
			`::warning::Not bundled yet (no room in ${MAX_PARTS[target]} part(s)); still served by their own Worker secrets: ${skipped.join(", ")}\n`,
		);
	}

	const envFile = process.env.GITHUB_ENV;
	if (!envFile) throw new Error("GITHUB_ENV is not set");
	for (const value of Object.values(bundle)) process.stdout.write(`::add-mask::${value}\n`);
	parts.forEach((part, index) => {
		const binding = PART_BINDINGS[index];
		const json = JSON.stringify(part);
		process.stdout.write(`::add-mask::${json}\n`);
		console.log(`${binding}: ${Object.keys(part).length} keys, ${jsonBytes(part)} bytes (${Object.keys(part).join(", ")})`);
		const delimiter = `${binding}_${randomUUID()}`;
		appendFileSync(envFile, `${binding}<<${delimiter}\n${json}\n${delimiter}\n`);
	});
}

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) main();
