# Phaseo agent replays

Use Node 24, Git, ripgrep and English Windows PowerShell 5.1. No workspace install is needed.
Live runs use the npm Codex CLI on Windows (tested with 0.179.0), signed in with ChatGPT.
They consume subscription quota. No Claude runs or API credentials are needed.

1. Optionally run `pnpm eval:mine <main-checkout-path>` on the machine holding the histories.
   Pass the primary Phaseo checkout when running from a worktree. This reads the Codex
   state_5 index and JSONL or Zstandard rollouts (including archived ones), Claude project
   JSONL and T3 statev2. It uses a known checkout, managed Phaseo worktree or matching
   Git origin, skips identified eval titles and branches and deduplicates by session ID.
   The private evidence index under `~/.phaseo-agent-evals/` contains counts keyed by
   session IDs. Never publish it. No transcript content is sent to the model.
2. Run `pnpm eval:test` for offline checks, including negative and positive controls.
3. Run `pnpm eval:baseline`, then `pnpm eval:run`. Each runs three serial trials per
   request in fresh temporary Git repositories. Each CLI call has a 90 second deadline.
   The CLI runs ephemerally with user config, shell, apps, plugins and subagents disabled.
4. Run `pnpm eval:compare`. The two reports in the private directory include the
   reconstructed prompts, per-trial outcome, elapsed time, token totals and CLI error-event
   counts. A completed run replaces its own report. Compare only fresh reports from the
   same grader revision. A failed or interrupted run can leave an earlier report in place.

## What is measured

The miner looks for diagnostic strings in tool results and explicit correction phrases
in user turns. Require two independent sessions before promoting a pattern. Review the
underlying incidents privately. A quoted error can match, and a session may have recovered.
Different IDs for the same conversation can remain. Older schemas, paraphrases and
non-English diagnostics can be missed. Counts measure signals, not task failure rates.

The live suite measures command generation and first actions. The system, agents, claude
and skill fields in the two JSON files are editable prompt excerpts, concatenated into
the request. They simulate instruction text, without replacing the CLI system prompt or
loading historical tool permissions. Codex is the only live model, even for cross-model
history. The baseline is reconstructed. The candidate includes the new repository guidance.

Only reviewed commands in the grader and cases run locally. An unknown completion stays
ungraded. The patch fixture simulates a stale edit and the dependency fixture scores the
first command without installing anything. Quoting, pathspec and timeout have offline
coverage only. The control is synthetic. The separator family is reserved for regression
checks. It was visible during development, so it is not a blind validation set.

Two matching failures in three trials reproduce a case. One is intermittent. A clear
baseline cannot distinguish an already-fixed issue from an insufficient reproduction.
Comparison fails on a drop in passes, incomplete grading or less than 90% on reproduced
cases. An empty reproduced set has no improvement score.

## Add a case

1. Reduce the incident to a public, invented example. Add a narrow signature to
   `mine.mts` and a fixture to `cases.mts`. Keep prompts independent of grader labels.
2. Add any required files to `fixture` and reviewed equivalents to `grade` in `run.mts`.
   Never execute model text. Mock communication, publishing and production operations.
3. Verify both the failure signature and corrected outcome offline. Freeze those checks
   before comparing both environments. Keep local reports and histories out of Git.
