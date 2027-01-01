import { execFileSync } from "node:child_process";
import { appendFileSync, readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

const shared = [
  "packages/shared/app-kit/", "packages/shared/phone-protocol/",
  "package.json", "pnpm-lock.yaml", "pnpm-workspace.yaml", "patches/",
  ".github/workflows/app-nightlies.yml", ".github/workflows/build-nightly.yml",
  ".github/scripts/nightly.mjs", ".github/scripts/nightly-notes.mjs",
];
export const inputs = {
  desktop: [...shared, "apps/desktop/", "apps/web/public/logos/", "apps/web/src/lib/og/assets/", "packages/shared/ui/", "packages/sdk/agent-sdk-ts/", "packages/sdk/sdk-ts/"],
  android: [...shared, "apps/mobile/"],
};

export function parseReleasePages(output) {
  return output.split("\n").filter(line => line.trim()).flatMap(line => JSON.parse(line));
}

export function previousRelease(app, releases) {
  return releases.filter(r => r.prerelease && !r.draft && r.tag_name.startsWith(app + "-v") && r.tag_name.includes("-nightly."))
    .sort((a, b) => Date.parse(b.published_at) - Date.parse(a.published_at))[0];
}

export function decide(app, releases, now, changedFiles) {
  const last = previousRelease(app, releases);
  if (!last) return "first build";
  if (now - Date.parse(last.published_at) < 6 * 3600_000) return "cooldown";
  const relevant = changedFiles(last.tag_name).some(file =>
    !/\.md$/i.test(file) && inputs[app].some(p => p.endsWith("/") ? file.startsWith(p) : file === p));
  return relevant ? "changes" : "unchanged";
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const app = process.argv[2];
  const env = process.env;
  const run = (command, args) => execFileSync(command, args, { encoding: "utf8", maxBuffer: 32 * 1024 * 1024 });
  const releases = parseReleasePages(run("gh", ["api", "--paginate", "repos/{owner}/{repo}/releases?per_page=100",
    "--jq", "map({tag_name,published_at,prerelease,draft}) | @json"]));
  const previous = previousRelease(app, releases)?.tag_name ?? "";
  const reason = env.GITHUB_EVENT_NAME !== "schedule" ? "manual or test" : decide(app, releases,
    Date.now(), tag => run("git", ["diff", "--no-renames", "--name-only", "-z", "refs/tags/" + tag, "HEAD", "--"]).split("\0"));
  const build = !["cooldown", "unchanged"].includes(reason);
  const base = JSON.parse(readFileSync(app === "desktop" ? "apps/desktop/package.json" : "apps/mobile/package.json")).version;
  const version = base + "-nightly." + new Date().toISOString().slice(0, 10).replaceAll("-", "") + "." + env.GITHUB_RUN_NUMBER;
  console.log(app, version, reason);
  appendFileSync(env.GITHUB_OUTPUT, "previous=" + previous + "\nbuild=" + build + "\nversion=" + version + "\ntag=" + app + "-v" + version + "\n");
}
