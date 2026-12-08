---
"@phaseo/web-api": patch
---

Return 404 from public per-model sections (pricing, pricing history, usage, performance, benchmarks, availability and others) when the model, or the model an alias points to, is hidden or disabled. Leave hidden and disabled models out of the catalogue pricing rules. The 404 is cached at the edge for one minute only, so a model shows soon after it is unhidden.
