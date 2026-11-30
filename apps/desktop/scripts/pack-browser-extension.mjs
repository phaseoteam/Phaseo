// Packs the Phaseo browser extension for the Chrome Web Store and Edge Add-ons:
//   node scripts/pack-browser-extension.mjs [output folder]
// Stores give the extension an id of their own and refuse a manifest "key", so the key (which pins the id when the app's
// copy is loaded unpacked) is left out. Add the store ids to extensionIds in src/main/browserBridge.ts once published,
// or the published extension can't connect.
/* global process, Buffer, console */
import { crc32, deflateRawSync } from "node:zlib";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const source = path.join(here, "..", "browser-extension");
const output = path.resolve(process.argv[2] ?? path.join(here, "..", "out"));
const files = ["manifest.json", "background.js", "popup.html", "popup.js", "icon.png"];

const manifest = JSON.parse(readFileSync(path.join(source, "manifest.json"), "utf8"));
delete manifest.key;
const contents = new Map(files.map(file => [file, file === "manifest.json" ? Buffer.from(`${JSON.stringify(manifest, null, "\t")}\n`) : readFileSync(path.join(source, file))]));

/** A plain zip (deflate, no extras), which both stores accept. */
function zip(entries) {
	const locals = [], centrals = [];
	let offset = 0;
	for (const [name, data] of entries) {
		const packed = deflateRawSync(data, { level: 9 }), nameBytes = Buffer.from(name), crc = crc32(data);
		const local = Buffer.alloc(30);
		local.writeUInt32LE(0x04034b50, 0); local.writeUInt16LE(20, 4); local.writeUInt16LE(0x0800, 6); local.writeUInt16LE(8, 8);
		local.writeUInt32LE(0, 10); local.writeUInt32LE(crc, 14); local.writeUInt32LE(packed.length, 18); local.writeUInt32LE(data.length, 22);
		local.writeUInt16LE(nameBytes.length, 26); local.writeUInt16LE(0, 28);
		const central = Buffer.alloc(46);
		central.writeUInt32LE(0x02014b50, 0); central.writeUInt16LE(20, 4); central.writeUInt16LE(20, 6); central.writeUInt16LE(0x0800, 8); central.writeUInt16LE(8, 10);
		central.writeUInt32LE(0, 12); central.writeUInt32LE(crc, 16); central.writeUInt32LE(packed.length, 20); central.writeUInt32LE(data.length, 24);
		central.writeUInt16LE(nameBytes.length, 28); central.writeUInt32LE(offset, 42);
		locals.push(local, nameBytes, packed); centrals.push(central, nameBytes);
		offset += local.length + nameBytes.length + packed.length;
	}
	const directory = Buffer.concat(centrals), end = Buffer.alloc(22);
	end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(entries.size, 8); end.writeUInt16LE(entries.size, 10);
	end.writeUInt32LE(directory.length, 12); end.writeUInt32LE(offset, 16);
	return Buffer.concat([...locals, directory, end]);
}

mkdirSync(output, { recursive: true });
const target = path.join(output, `phaseo-browser-extension-${manifest.version}.zip`);
writeFileSync(target, zip(contents));
console.log(`Packed ${files.length} files (version ${manifest.version}, no key) into ${target}`);
