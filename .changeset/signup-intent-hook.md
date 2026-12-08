---
"@phaseo/web": patch
---

Email sign-ups from the sign-up form now get a short-lived sign-up pass, which Supabase Auth's before-user-created hook requires. Once the hook is enabled, accounts can no longer be created by calling the Auth API directly.
