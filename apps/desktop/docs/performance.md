# Performance suite

`pnpm --filter @phaseo/desktop perf` builds the app, measures it on fixture workspaces and writes
`output/perf/<time>/report.md`, `report.json` and `report.html`. The HTML page shows headline changes, a before/after dot
chart per section, time to interactive per profile, and the distribution of every keystroke and frame; rebuild it from
saved reports with `node scripts/perf/report-html.mjs <report.json> [--baseline=<earlier report.json>]`. Nothing reaches the network: models are fixed, local agents are
hidden, and the streaming load talks to a stand-in gateway on 127.0.0.1.

## What it measures

| Section | How | Metrics |
| --- | --- | --- |
| Startup | `scripts/perf/perf-app.mjs` launches the built app on a copy of a template profile, timed from the moment the runner spawns Electron. Three profiles: first launch (no chats), a few chats, and 2,000 chats with very long ones. Each runs `--runs` times on a fresh copy (no code cache) and again on one reused profile (warm caches, the usual launch). | Electron boot, main bundle load, app ready, window created, renderer started, HTML parsed, first paint, React render start (`phaseo:render-start`), workspace loaded (`phaseo:workspace-ready`), window shown, interactive (workspace loaded and the sidebar and main pane drawn), long tasks before interactive |
| Memory and idle CPU | `app.getAppMetrics()` 3 s after startup, and CPU over the next 10 s with nobody touching the app. | Private bytes per process type, idle CPU per process type |
| Interactions | The 2,000-chat profile. Input is sent with `webContents.sendInputEvent`, so the page sees trusted events, and timed from the event's own timestamp to the first frame after the result has drawn. | Opening chats (small, 2,000 turns, 600 Code turns, a 400 KB answer with a 900-row table, 300 turns of pasted files; first time and again), switching chats, scrolling the long chat (frame times, frames over 33 ms, long-task time), typing in the composer (key to next frame), switching to Code and back, the command palette and its message search, and main-process reads over IPC |
| Parallel streaming | `scripts/fixtures/load-gateway.mjs` streams to `--load` Chat and Code chats at once, driven by `scripts/parallel-load.mjs`. | Chats finished, peak running, main-process response p50/p95, window frame p95, frames over 50 ms, memory before and at peak |
| Store | `src/main/storeLoad.bench.test.ts`: eight chats streaming into long histories while the window reads, and a second connection writing. | Per-operation p50 (and p95), main-thread share for eight streams, WAL bytes per flush, database size |
| Bundle | Sizes of `dist/`. | Renderer JavaScript (all and before first paint), stylesheets, main bundle |

## Options

```sh
pnpm --filter @phaseo/desktop perf -- --runs=5                 # launches per startup profile (default 5)
pnpm --filter @phaseo/desktop perf -- --only=startup,bundle    # any of startup, interactions, load, store, bundle
pnpm --filter @phaseo/desktop perf -- --skip-build             # measure the current dist/
pnpm --filter @phaseo/desktop perf -- --load=50,50,55          # Chat chats, Code chats, seconds
pnpm --filter @phaseo/desktop perf -- --baseline=output/perf/<earlier>/report.json --fail-on-regression
```

With `--baseline`, each metric shows its earlier median and the change; a metric counts as worse or better when its
median moves by more than `--threshold` percent (default 10) and by more than a small floor for its unit (15 ms, 20 MB,
1 point of CPU, 5 KB, 1 frame), so noise on small numbers is not flagged.

## Finding the cause

`electron scripts/perf/perf-app.mjs --profile=<copied profile> --scenario=startup --out=result.json --cpu-profile=<dir>`
writes `main-startup.cpuprofile`, `renderer-startup.cpuprofile` and `main-idle.cpuprofile`. Open them in DevTools
(Performance → Load profile), or print the heaviest functions and files:

```sh
node scripts/perf/profile-summary.mjs <dir>/main-startup.cpuprofile --top=30
```

## Keeping startup fast

What holds up the first window, and what the app does about it (compared with T3 Code and OpenCode, Nov 2026):

- **Process launches on the main thread.** Starting a process blocks the thread that starts it until Windows lets it
  run, and an antivirus scan of a command line it hasn't seen lately holds that for 0.5–1.7 s. Electron's main thread
  is also the browser's UI thread, so the window can't load while it waits. The credential helper (PowerShell, DPAPI)
  runs from a worker thread (`windowsCredentialEncryption.ts`); Factory's `gh` and agent checks start 4 s after launch
  unless the window asks for them first.
- **Compiling the main bundle.** `boot.mjs` turns on Node's compile cache before loading `index.mjs`, so launches after
  the first skip parsing and compiling it. `@cursor/sdk` loads when Grok Build is first used.
- **Packages loaded before the window.** Resolving a heavy package through pnpm's links cost ~350 ms on Windows (the
  MCP SDK with ajv and zod). It loads after the window (`src/main/mcpSdk.ts`), warmed 3 s in.
- **A blank window.** `index.html` draws the Phaseo logo before any script runs, and the workspace removes it once the
  accounts have loaded, so nothing is drawn from the empty placeholder (such as a sign-in card).
- **JavaScript before first paint.** Settings, Usage, Scheduled, pull requests, Factory and the terminal load when first
  opened (and in the background once the window is idle); provider logos are files, not inlined. Check what the first
  paint loads with `index.html`'s `modulepreload` list.
- Tried and dropped: one chunk for everything the entry imports (slower: one 4 MB file instead of parallel loads), and
  serving the renderer from a custom scheme for V8's code cache (no clear gain here, and it would move `localStorage`
  to a new origin).

Watch for a real home folder: `--real-home` includes the credential helper and transcript import, which a clean
profile skips.

## Checks in CI

- **Startup budgets, on every desktop pull request** (`pnpm perf:budgets`, in `desktop.yml` after the build). No
  timing, so they never flake:
  - Packages imported before the window, followed through the built main bundle's static imports from `boot.mjs`,
    must be listed in `perf-budgets.json`'s `eagerPackages` (today `electron` and `node-pty`). A new one fails with
    where it's imported; import it where it's first used instead, as `mcpSdk.ts` does.
  - Byte ceilings for the main code loaded up front, the preload, and what the window loads before first paint
    (raw and gzip), about 10% over the current build.
  - The compile cache is on in `boot.mjs`, the loading logo is in `index.html`, and no classic script blocks first paint.
  - After an intended change, `pnpm perf:budgets --update` rewrites the byte budgets from the current build; say why in
    the pull request.
- **The full suite, nightly on main** (`desktop-perf.yml`, 03:23 UTC): every section, compared with the last
  successful night's report. A metric more than 25% worse fails the run (shared runners vary by 20–40%, so smaller
  moves only show in the report). The report is in the run summary and as an artifact. A failed night isn't used as
  the next baseline, so a slowdown keeps failing until it's fixed; after an accepted one, run the workflow by hand
  with "record only". It also runs once on a pull request that changes the suite, recording only.

## Comparing fairly

- Compare runs from the same machine, on power, with other heavy apps closed. The report records the machine.
- Run the two builds back to back. Startup moved by 25–40% between two runs of unchanged startup code an hour apart
  (file cache and background load), so a startup change smaller than that needs repeated, interleaved runs.
- Interaction metrics with n = 1 move by 10–40% from run to run; trust the large changes and the IPC reads (n = 5+).
- By default every launch gets an empty home folder, so Claude Code and Codex transcripts on the machine are not
  imported during the measurement. `--real-home` measures with them (idle CPU then includes that import).
- Medians are reported with p95, min and max; raise `--runs` when the spread is wide.
- The first launch on a fresh copy has no code cache, so it is slower than the reused profile; compare like with like.
