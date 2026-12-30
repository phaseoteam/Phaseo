---
"@phaseo/gateway-api": patch
---

Reduce repeated gateway KV reads by keeping versioned key and model context in Worker memory and loading workspace metadata only on model misses. Credit checks remain independent.
