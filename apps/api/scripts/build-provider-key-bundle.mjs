// Builds the GATEWAY_PROVIDER_KEYS secret for the gateway deploy job.
//
// Usage: node apps/api/scripts/build-provider-key-bundle.mjs <secrets.env>
//
// <secrets.env> is the file the secrets action writes for the whole provider-keys path
// (KEY='value' per line). Only the names in src/runtime/provider-key-names.json are kept.
// When at least one is set, the JSON is masked and exported to GITHUB_ENV as
// GATEWAY_PROVIDER_KEYS; with none, nothing is exported, so the Worker keeps its current
// secret. Only key names are ever printed, never values. The input file is deleted.

import { randomUUID } from "node:crypto";
import { appendFileSync, existsSync, readFileSync, rmSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const names = JSON.parse(readFileSync(join(here, "../src/runtime/provider-key-names.json"), "utf8"));

export function parseDotenv(text) {
	const values = new Map();
	for (const line of text.split(/\r?\n/)) {
		const match = /^([A-Za-z_][A-Za-z0-9_]*)='(.*)'$/.exec(line);
		if (match) values.set(match[1], match[2]);
	}
	return values;
}

export function buildBundle(values, keyNames = names) {
	const bundle = {};
	for (const name of keyNames) {
		const value = values.get(name)?.trim();
		if (value) bundle[name] = value;
	}
	return bundle;
}

function main() {
	const input = process.argv[2];
	if (!input) throw new Error("usage: build-provider-key-bundle.mjs <secrets.env>");
	let values = new Map();
	try {
		if (existsSync(input)) values = parseDotenv(readFileSync(input, "utf8"));
	} finally {
		rmSync(input, { force: true });
	}

	const bundle = buildBundle(values);
	const present = Object.keys(bundle);
	const missing = names.filter((name) => !present.includes(name));
	console.log(`Provider keys found: ${present.length} of ${names.length}${present.length ? ` (${present.join(", ")})` : ""}`);
	if (missing.length) console.log(`Not set (skipped): ${missing.join(", ")}`);
	if (present.length === 0) {
		console.log("No provider keys set; GATEWAY_PROVIDER_KEYS is left unchanged on the Worker.");
		return;
	}

	const json = JSON.stringify(bundle);
	for (const value of Object.values(bundle)) process.stdout.write(`::add-mask::${value}\n`);
	process.stdout.write(`::add-mask::${json}\n`);
	const envFile = process.env.GITHUB_ENV;
	if (!envFile) throw new Error("GITHUB_ENV is not set");
	const delimiter = `GATEWAY_PROVIDER_KEYS_${randomUUID()}`;
	appendFileSync(envFile, `GATEWAY_PROVIDER_KEYS<<${delimiter}\n${json}\n${delimiter}\n`);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) main();
