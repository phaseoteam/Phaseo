---
"@phaseo/web": minor
"@phaseo/web-api": minor
"@phaseo/gateway-api": minor
---

"Confirm it's you" now covers more than purchases. Under Settings, Account, MFA you can ask for a code before creating or rotating API keys, adding or changing provider keys, changing payment methods, deleting keys or workspaces, and changing workspace members (including approving join requests), and choose whether to confirm every credit purchase or only unusual ones. Workspace owners can require any of these for every member. Turning a protection off asks for a code too. Auto Top-Up now needs two-factor sign-in, with no way round it, and a fresh authenticator code to turn it on or change it; turning it off never asks. An authenticator app added in the last day can't confirm yet: the code is emailed until then. You get an email whenever an authenticator app is added. Turning a paused key back on or changing its limits, IP allowlist or storage counts as an API key change, and opening the Stripe billing portal as a payment methods change. A new "Confirm it's you" guide in the docs explains it all.

`PATCH /v1/notifications/settings` can no longer turn Auto Top-Up on or change it, because that needs an authenticator code; it returns `403 confirmation_required`. Turning it off from the API still works.
