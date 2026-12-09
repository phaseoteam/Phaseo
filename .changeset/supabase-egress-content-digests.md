---
"@phaseo/web-api": patch
---

Cut billed Supabase egress from public pages further. Model pricing, subscription plans, model benchmarks and pricing sources are now kept until their content changes, checked against a small database digest, instead of until the catalogue revision moves. The gateway model list is built once per catalogue revision for every `ids` filter, and benchmark pages share their results for six hours while model visibility is still checked on every load.
