import { spawnSync } from "node:child_process";

function readGit(...args) {
	const result = spawnSync("git", args, { encoding: "utf8", stdio: ["inherit", "pipe", "inherit"] });
	return result.status === 0 ? result.stdout.trim() : null;
}

const tracking = "refs/remotes/origin/main";
const branch = "refs/heads/main";
const local = readGit("rev-parse", "--verify", "--quiet", tracking);
if (!local || readGit("ls-remote", "--exit-code", "origin", branch) !== `${local}\t${branch}`) {
	const fetch = spawnSync("git", ["fetch", "origin", `+${branch}:${tracking}`], { stdio: "inherit" });
	if (fetch.status !== 0) process.exit(fetch.status ?? 1);
}

const main = readGit("rev-parse", "--verify", tracking);
if (!main) process.exit(1);
console.log(main);
