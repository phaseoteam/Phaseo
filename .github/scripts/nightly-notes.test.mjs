import assert from "node:assert/strict";
import test from "node:test";
import { change, contributors, newcomers, notePaths, render } from "./nightly-notes.mjs";
import { previousRelease } from "./nightly.mjs";

const pr = {
  number: 17, title: "feat(desktop): add search", author: { login: "alex", __typename: "User" },
  mergedAt: "2026-12-01T10:00:00Z", closingIssuesReferences: { nodes: [{ number: 9, url: "https://github.com/team/repo/issues/9" }] },
  body: "## What changed\n<!-- Please describe -->\n- Desktop: Search local chats.\n- Android: Search recent chats.\n## Why\nHidden context",
};
const repo = "team/repo";
const entry = { ...change("desktop", pr, []), sha: "1234567", pr, authors: ["alex", "lee"] };

test("matches the app and channel even when the latest release is a draft, stable or another app", () => {
  const tags = ["desktop-v1-nightly.1", "android-v1-nightly.2", "desktop-v2", "desktop-v2-nightly.3"];
  const releases = tags.map((tag_name, i) => ({ tag_name, draft: i === 3, prerelease: i !== 2, published_at: new Date(i * 1000).toISOString() }));
  assert.equal(previousRelease("desktop", releases).tag_name, tags[0]);
  assert.equal(previousRelease("android", releases).tag_name, tags[1]);
  assert.equal(previousRelease("desktop", []), undefined);
  for (const app of ["desktop", "android"]) {
    const paths = notePaths(app);
    assert.ok(paths.includes("packages/shared/phone-protocol/"));
    assert.equal(paths.includes("apps/mobile/"), app === "android");
    assert.ok(!paths.includes("pnpm-lock.yaml") && !paths.includes("packages/sdk/sdk-ts/"));
  }
});

test("uses only matching Changesets then scoped PR bullets then titles", () => {
  const file = '---\n"@phaseo/mobile": major\n---\n\n- Back up your history.\n- Restart the app.';
  assert.deepEqual(change("android", pr, [file]), { category: "Breaking changes", text: "Back up your history. Restart the app." });
  assert.equal(change("desktop", pr, [file]).text, "Search local chats.");
  assert.equal(change("android", pr, []).text, "Search recent chats.");
  assert.deepEqual(change("android", { title: "fix: handle empty lists (#2)" }, []), { category: "Bug fixes", text: "Handle empty lists" });
  assert.equal(change("desktop", { ...pr, labels: { nodes: [{ name: "security" }] } }, []).category, "Security");
  const untrusted = change("desktop", { title: "fix: @group <img src=x> [click](https://evil.invalid)" }, []);
  assert.doesNotMatch(untrusted.text, /@group|<img|evil\.invalid/);
});

test("keeps URLs, mentions and issue references in prose out of GitHub autolinks", () => {
  const { text } = change("desktop", { title: "fix: visit https://example.org www.example.org #123 team/repo#42 @person" }, []);
  assert.equal(text, "Visit https\\://example.org www\\.example.org #\u200b123 team/repo#\u200b42 @\u200bperson");
});

test("the strongest app-specific bump survives either Changeset order", () => {
  const file = bump => '---\n"@phaseo/desktop": ' + bump + '\n---\nChange storage.';
  for (const [bump, expected] of [["major", "Breaking changes"], ["minor", "New features"]]) {
    const files = [file(bump), file("patch")];
    for (const order of [files, [...files].reverse()]) {
      assert.equal(change("desktop", { title: "Update storage" }, order).category, expected);
    }
  }
});

test("a checked template box or impact label takes precedence over a feature title", () => {
  assert.equal(change("desktop", { ...pr, body: "- [X] Breaking change" }, []).category, "Breaking changes");
  assert.equal(change("desktop", { ...pr, labels: { nodes: [{ name: "Impact: Breaking" }] } }, []).category, "Breaking changes");
  assert.equal(change("desktop", { ...pr, body: "- [ ] Breaking change" }, []).category, "New features");
});

test("credits each GitHub identity once, excluding automation and unlinked emails", () => {
  const authors = ["alex", "lee", "dependabot", "claude", "ci[bot]"].map(login => ({ user: { login } }));
  assert.deepEqual(contributors(pr, [...authors, { user: null }]), ["alex", "lee"]);
  assert.deepEqual(contributors({ author: { login: "bot", __typename: "Bot" } }, []), []);
});

test("checks repository history before the earliest included merge and never guesses a badge", () => {
  const later = { ...entry, pr: { ...pr, mergedAt: "2026-12-02T10:00:00Z" } };
  const first = newcomers(repo, [later, entry], query => {
    assert.match(query, /repo:team\/repo is:pr is:merged author:alex merged:<2026-12-01T10:00:00Z/);
    return { u0: { issueCount: 0 } };
  });
  assert.deepEqual([...first], ["alex"]);
  assert.equal(newcomers(repo, [entry], () => ({ u0: { issueCount: 5 } })).size, 0);
  assert.equal(newcomers(repo, [entry], () => ({})).size, 0);
});

test("renders a linked comparison, contributor credits and no empty categories", () => {
  const options = { app: "desktop", repo, sha: "abcdef0", entries: [entry], first: new Set(["alex"]) };
  const md = render({ ...options, previous: "desktop-v1-nightly.1" });
  for (const part of ["## New features", "/pull/17", "/issues/9", "by @alex, @lee", "First merged contribution",
    "/compare/desktop-v1-nightly.1...abcdef0", "/issues/new/choose"]) assert.ok(md.includes(part), part);
  assert.doesNotMatch(md, /## Bug fixes|Hidden context/);
  const empty = render({ ...options, entries: [] });
  assert.match(empty, /First Phaseo Desktop nightly/);
  assert.doesNotMatch(empty, /compare\/|## Contributors/);
});

test("template comments cannot supply metadata or join Markdown fragments", () => {
  const body = "## What changed\n<!--\n- Desktop: Example\n- [x] Breaking change\n-->\n" +
    "- Desk<!-- hidden -->top: Ignore\n- Desktop: Show <<!-- hidden -->!-- details\n" +
    "<!-- unfinished\n- [x] Breaking change";
  assert.deepEqual(change("desktop", { title: "feat: fallback", body }, []), {
    category: "New features", text: "Show &lt; !-- details",
  });
});
