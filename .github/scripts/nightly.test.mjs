import assert from "node:assert/strict";
import test from "node:test";
import { decide, parseReleasePages } from "./nightly.mjs";

test("parses paginated gh output with blank lines and a final newline", () => {
  const pages = '[{"tag_name":"first"}]\r\n  \n[{"tag_name":"second"}]\n';
  assert.deepEqual(parseReleasePages(pages), [{ tag_name: "first" }, { tag_name: "second" }]);
  assert.deepEqual(parseReleasePages("[]\n"), []);
  assert.throws(() => parseReleasePages("[broken\n"), SyntaxError);
});

const published = Date.parse("2026-12-18T08:00:00Z");
const due = published + 6 * 3600_000;
const release = { prerelease: true, published_at: new Date(published).toISOString(), tag_name: "desktop-v0.1.0-nightly.20261218.1" };

test("first build ignores stable, draft and other app releases", () => {
  const others = [release, { ...release, tag_name: "android-v0.1.0-nightly.1", draft: true },
    { ...release, tag_name: "android-v0.1.0", prerelease: false }];
  assert.equal(decide("android", others, due, assert.fail), "first build");
});

test("cooldown runs from the newest published nightly and expires at six hours", () => {
  const older = { ...release, published_at: new Date(0).toISOString(), tag_name: "desktop-v0.1.0-nightly.0" };
  assert.equal(decide("desktop", [older, release], due - 1, assert.fail), "cooldown");
  assert.equal(decide("desktop", [older, release], due, tag => {
    assert.equal(tag, release.tag_name);
    return ["apps/desktop/src/main/index.ts"];
  }), "changes");
});

test("skip unrelated changes and rebuild consumers of shared inputs", () => {
  for (const app of ["desktop", "android"]) {
    const last = { ...release, tag_name: release.tag_name.replace("desktop", app) };
    const check = (...paths) => decide(app, [last], due, () => paths);
    assert.equal(check("apps/web/index.ts", "apps/desktop/README.md", "supabase/migrations/test.sql"), "unchanged");
    for (const asset of ["apps/web/public/logos/codex.svg", "apps/web/src/lib/og/assets/Montserrat-Regular.ttf"]) {
      assert.equal(check(asset), app === "desktop" ? "changes" : "unchanged");
    }
    assert.equal(check("packages/shared/phone-protocol/src/direct.ts"), "changes");
    assert.equal(check("apps/mobile/app.json"), app === "android" ? "changes" : "unchanged");
    assert.equal(check("packages/sdk/agent-sdk-ts/src/index.ts"), app === "desktop" ? "changes" : "unchanged");
  }
});
