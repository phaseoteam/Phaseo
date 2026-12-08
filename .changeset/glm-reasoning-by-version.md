---
"@phaseo/gateway-api": patch
---

GLM-5.4 and later GLM models on Z.ai and Alibaba Cloud now get the reasoning handling GLM-5.3 has: `reasoning.effort` maps to the model's `low`, `high` or `max` level instead of being dropped, and a request to turn reasoning off runs at `low` instead of failing, because these models always reason.
