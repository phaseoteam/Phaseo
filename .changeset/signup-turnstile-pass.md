---
"@phaseo/web": patch
---

Email sign-ups now pass a Cloudflare Turnstile check and get a short-lived sign-up pass, which Supabase Auth's before-user-created hook requires. Accounts can no longer be created by calling the Auth API directly.
