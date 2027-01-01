---
"@phaseo/desktop": patch
---

Subscription limits are more accurate:

- Codex model buckets no longer join a login's 5-hour and weekly pools.
- A spent per-model limit (Opus weekly, a Codex model bucket) only marks the login out of usage for that model.
- A settled chat no longer resumes when its usage limit resets.
- A failed limits check, or a hub that can't list its accounts, keeps the last good reading in the rings and pools instead of dropping it.
- Pool cards count a window whose reset has passed as full again.
- A transcript renamed over the old file is read again from the start, so its usage isn't skipped.
- Limited chats get a reset time from Codex's "Try again at 3:37 PM", CLIProxyAPI's "reset after 2h16m10s" and Google's quota durations.
- Usage hubs name the providers they don't read.
