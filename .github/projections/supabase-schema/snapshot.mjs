import { execFileSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { extractSchema } from "./schema.mjs";

// Read blobs directly. Never check out the PR, follow symlinks or load its extractor.
const git = (args, input) => execFileSync("git", args, { input, maxBuffer: 64 * 1024 * 1024 });
function snapshot(sha) {
	if (!/^[a-f0-9]{40}$/.test(sha)) throw new Error("Expected a full commit SHA");
	const entries = git(["ls-tree", "-rz", sha, "supabase/schemas/"]).toString().split("\0")
		.map(line => /^100[0-7]{3} blob ([a-f0-9]+)\t(supabase\/schemas\/[^/]+\/tables\/[^/]+\.sql)$/.exec(line))
		.filter(Boolean);
	const blobs = git(["cat-file", "--batch"], entries.map(([, id]) => id + "\n").join(""));
	const sql = new Map();
	let offset = 0;
	for (const [, id, path] of entries) {
		const end = blobs.indexOf(10, offset);
		const [oid, type, size] = blobs.toString("ascii", offset, end).split(" ");
		if (oid !== id || type !== "blob") throw new Error("Missing SQL blob " + id);
		offset = end + 1 + Number(size);
		sql.set(path, blobs.toString("utf8", end + 1, offset));
		offset++;
	}
	return extractSchema([...sql.keys()].sort(), file => sql.get(file));
}

const [, , base, head, directory] = process.argv;
for (const [name, sha] of [["before", base], ["after", head]]) {
	const { entities, ...data } = snapshot(sha);
	writeFileSync(directory + "/" + name + ".json", JSON.stringify({ protocolVersion: 0, ...data, entities: Object.entries(entities).map(([id, item]) => ({ id, ...item })) }));
}
