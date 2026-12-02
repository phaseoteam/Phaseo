---
"@phaseo/gateway-api": minor
"@phaseo/web": minor
"@phaseo/web-api": patch
"@phaseo/docs": patch
"@phaseo/sdk": minor
---

Support Gemini 4 Live and Gemini 4 Live Translate in realtime sessions. `thinking_level` now works for `google/gemini-4-live` (`minimal`, `low`, `medium`, `high`) as well as Gemini 3.8 Live Extended Thinking, and a level a model doesn't accept is rejected instead of ignored. Live Translate models take a new `translation` object with `target_language_code` and `echo_target_language`, keep the speaker's voice unless a preset is chosen, and are billed from the token usage Google reports. The realtime room gets per-model thinking levels, a target language picker, an echo setting, and a searchable picker for Google's 2,000+ preset voices.
