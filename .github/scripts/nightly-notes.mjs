import { execFileSync } from "node:child_process";
import { pathToFileURL } from "node:url";
import { inputs } from "./nightly.mjs";

const sections = ["Breaking changes", "New features", "Design", "Performance", "Bug fixes", "Security", "Improvements", "Documentation", "Known issues"];
const conventional = /^(feat|fix|perf|docs|security|design|style|chore|build|test|refactor|ci)(?:\([^)]*\))?(!)?:\s*/i;
const run = (command, args, input) => execFileSync(command, args, { input, encoding: "utf8", maxBuffer: 32 * 1024 * 1024 }).trim();
const git = (...args) => run("git", args);

// Treat PR prose as plain text. Only links and usernames from GitHub metadata become Markdown.
function plain(value) {
  return value.replace(/!\[[^\]]*\]\([^)]*\)/g, "").replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/[*_]{2}/g, "").replace(/\s+/g, " ").trim()
    .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
    .replace(/[\\[\]*_|\x60]/g, "\\$&")
    .replace(/:(?=\/\/)/g, "\\:").replace(/\bwww\./gi, "www\\.")
    // GitHub links references after Markdown unescaping. Break the token, not its appearance.
    .replace(/@|#(?=\d)/g, "$&\u200b");
}

export function change(app, pr, files) {
  const pkg = app === "desktop" ? "@phaseo/desktop" : "@phaseo/mobile";
  const notes = [];
  const bumps = new Set();
  for (const file of files) {
    const parts = file.split(/^---\s*$/m);
    const match = parts[1]?.match(new RegExp("^\\s*[\"']?" + pkg + "[\"']?\\s*:\\s*(major|minor|patch)\\b", "m"));
    if (!match) continue;
    bumps.add(match[1]);
    notes.push(...parts.slice(2).join("\n").trim().split(/\n\s*(?:[-*] |\n)/));
  }
  // Hide template examples without joining fragments across a comment.
  const body = (pr.body ?? "").replace(/<!--[\s\S]*?(?:-->|$)/g, " ");
  const summary = body.split(/^## What changed\s*$/im)[1]?.split(/^## /m)[0];
  const audience = app === "desktop" ? "Desktop" : "(?:Android|Mobile)";
  const bullet = summary?.match(new RegExp("^[-*] " + audience + ":\\s*(.+)$", "im"))?.[1];
  const title = pr.title.replace(conventional, "").replace(/\s*\(#\d+\)$/, "");
  const lines = notes.length ? notes : [bullet || title];
  const text = lines.map(line => plain(line.replace(/^\s*[-*]\s+/, ""))).filter(Boolean).join(" ") || plain(title);
  const type = pr.title.match(conventional);
  const labels = new Set(pr.labels?.nodes.map(l => l.name.toLowerCase()));
  const label = sections.find(name => labels.has(name.toLowerCase()));
  const breaking = bumps.has("major") || type?.[2] || labels.has("impact: breaking") ||
    /^BREAKING CHANGE:|^\s*-\s*\[x\]\s*Breaking change\b/im.test(body);
  const category = breaking ? "Breaking changes" :
    label ?? ({ feat: "New features", fix: "Bug fixes", perf: "Performance", docs: "Documentation",
      security: "Security", design: "Design", style: "Design" })[type?.[1].toLowerCase()] ??
    (bumps.has("minor") || /- \[x\] New feature/i.test(body) ? "New features" :
      /- \[x\] Bug fix/i.test(body) ? "Bug fixes" : "Improvements");
  const brief = text.length > 480 ? text.slice(0, 477).replace(/\s+\S*$/, "") + "..." : text;
  return { category, text: brief.replace(/^[a-z]/, letter => letter.toUpperCase()) };
}

function graphql(query) {
  return JSON.parse(run("gh", ["api", "graphql", "-F", "query=@-"], query)).data;
}

export function notePaths(app) {
  // Dependency bumps can force a rebuild without changing either app's behavior.
  return inputs[app].filter(path => /^(apps\/|packages\/shared\/|\.github\/)/.test(path));
}

function collect(app, repo, previous, sha) {
  // Only first-parent changes landed on the release branch. An initial build has no historical baseline.
  const range = previous ? ["refs/tags/" + previous + ".." + sha] : ["-15", sha];
  const hashes = git("log", "--first-parent", "--format=%H", ...range, "--", ...notePaths(app))
    .split("\n").filter(Boolean);
  const [owner, name] = repo.split("/");
  const result = [];
  for (let offset = 0; offset < hashes.length; offset += 15) {
    const batch = hashes.slice(offset, offset + 15);
    const fields = batch.map(sha => 'c' + sha + ':object(oid:"' + sha + '"){... on Commit { ' +
      'messageHeadline authors(first:50){nodes{user{login}}} associatedPullRequests(first:10){nodes{' +
      'number title body mergedAt mergeCommit{oid} author{login __typename} labels(first:30){nodes{name}} ' +
      'closingIssuesReferences(first:10){nodes{number url}}}} }}');
    const data = graphql('query {repository(owner:"' + owner + '",name:"' + name + '"){' + fields.join("\n") + '}}').repository;
    for (const sha of batch) {
      const commit = data["c" + sha];
      if (!commit) throw new Error("GitHub could not resolve " + sha);
      const pr = commit.associatedPullRequests.nodes.find(p => p.mergedAt && p.mergeCommit?.oid === sha);
      const files = git("diff-tree", "--root", "--first-parent", "--diff-merges=first-parent", "--no-commit-id", "--name-only", "--diff-filter=A", "-r", sha, "--", ".changeset")
        .split("\n").filter(path => /^\.changeset\/[\w.-]+\.md$/.test(path)).map(path => git("show", sha + ":" + path));
      const authors = contributors(pr, commit.authors.nodes);
      result.push({ ...change(app, pr ?? { title: commit.messageHeadline }, files), sha, pr, authors });
    }
  }
  return result;
}

export function contributors(pr, authors) {
  const owner = pr?.author;
  const logins = [owner?.__typename === "User" ? owner.login : null, ...authors.map(a => a.user?.login)];
  return [...new Set(logins.filter(login => login && !/^(dependabot|renovate|web-flow|github-actions|copilot|claude)$|\[bot\]$/i.test(login)))];
}

// Credit first merged PRs across the repository, independently of which app shipped them.
export function newcomers(repo, entries, query = graphql) {
  const first = new Map();
  for (const { pr, authors } of entries) {
    const login = pr?.author?.login;
    if (login && authors.includes(login) && (!first.has(login) || first.get(login) > pr.mergedAt)) first.set(login, pr.mergedAt);
  }
  if (!first.size) return new Set();
  const queries = [...first].map(([login, date], i) => 'u' + i + ':search(type:ISSUE,first:1,query:"repo:' +
    repo + ' is:pr is:merged author:' + login + ' merged:<' + date + '"){issueCount}');
  try {
    const data = query("query {" + queries.join("\n") + "}");
    return new Set([...first.keys()].filter((_, i) => data["u" + i]?.issueCount === 0));
  } catch {
    console.warn("Could not verify first contributions. Omitting first-time badges.");
    return new Set();
  }
}

export function render({ app, repo, previous, sha, entries, first }) {
  const root = "https://github.com/" + repo;
  const product = app === "desktop" ? "Desktop" : "Android";
  const lines = [previous ? "Changes since [" + previous + "](" + root + "/releases/tag/" + previous + ")." :
    "First Phaseo " + product + " nightly. Here are recent highlights."];
  if (!entries.length) lines.push("No direct app changes in this build. See the commit history for dependency and build updates.");
  const highlights = entries.slice(0, 60);
  if (entries.length > highlights.length) lines.push("Showing the 60 most recent changes. The full comparison is linked below.");
  for (const section of sections) {
    const items = highlights.filter(e => e.category === section);
    if (!items.length) continue;
    lines.push("", "## " + section, "");
    for (const { text, pr, sha: id, authors } of items) {
      const source = pr ? "[#" + pr.number + "](" + root + "/pull/" + pr.number + ")" : "[" + id.slice(0, 7) + "](" + root + "/commit/" + id + ")";
      const issues = pr?.closingIssuesReferences?.nodes.map(issue => "[#" + issue.number + "](" + issue.url + ")") ?? [];
      const credit = authors.length ? " by " + authors.map(login => "@" + login).join(", ") : "";
      lines.push("- " + text + " \u00b7 " + [source, ...issues].join(", ") + credit);
    }
  }
  const people = [...new Set(entries.flatMap(e => e.authors))].sort();
  if (people.length) {
    lines.push("", "## Contributors", "");
    for (const login of people) {
      lines.push('- <img src="https://github.com/' + login + '.png?size=40" width="20" height="20" alt=""> @' + login +
        (first.has(login) ? " \u00b7 **First merged contribution**" : ""));
    }
  }
  const history = previous ? "[Full changelog](" + root + "/compare/" + previous + "..." + sha + ")" :
    "[Commit history](" + root + "/commits/" + sha + ")";
  lines.push("", history + " \u00b7 [Report an issue](" + root + "/issues/new/choose)");
  return lines.join("\n");
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { APP: app, GITHUB_REPOSITORY: repo, PREVIOUS: previous } = process.env;
  // A PR checkout points at a temporary merge. Preview only changes that actually landed.
  const sha = git("rev-parse", process.env.GITHUB_EVENT_NAME === "pull_request" ? "HEAD^1" : "HEAD");
  const entries = collect(app, repo, previous, sha);
  console.log(render({ app, repo, previous, sha, entries, first: newcomers(repo, entries) }));
}
