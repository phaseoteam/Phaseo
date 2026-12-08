---
"@phaseo/gateway-api": patch
"@phaseo/web-api": patch
---

Cut billed Supabase egress from catalogue reads. Model page pricing and stealth-route reads are cached by catalogue revision for up to an hour, public subscription plan reads are shared for 15 minutes, and the per-minute public model announcement check skips while the catalogue is unchanged, with a full check every hour.
