---
"@phaseo/desktop": minor
---

- A Welcome page sets up Claude Code, Codex and Antigravity: each shows whether it is installed and signed in, with Install (the vendor's own installer, for your user account only) or Sign in. Phaseo's own sign-in is there too, and the page can be skipped. It opens while no agent is signed in, and from the app menu (Set up agents) and Settings → Accounts.
- Antigravity uses the `agy` on PATH when it is new enough, and otherwise a copy Phaseo downloads from Google and checks against its published SHA-512. Phaseo's copy shows an Update when it is older than Phaseo needs or a newer release is out.
- When Antigravity stops before it can start or sign in and Node.js is missing, the error now says to install Node.js instead of asking you to sign in again.
