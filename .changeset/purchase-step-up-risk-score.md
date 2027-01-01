---
"@phaseo/web": minor
---

Credit purchases that don't look like the account's owner now ask "Confirm it's you" first. Each purchase is scored against the account's own history: amounts, how many purchases and how much in a day, a newly added card, recent email or password changes, inactivity, the hour compared with past purchases, devices, countries and time zones, and signs of automation. Accounts with two-factor sign-in confirm with their authenticator app; others get a 6-digit code by email. A confirmation lasts 10 minutes. A risky purchase right after a sign-in change, on an account that can only confirm by email, is paused for support.
