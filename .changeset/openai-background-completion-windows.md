---
"@phaseo/gateway-api": minor
"@phaseo/sdk": minor
---

`/v1/responses` now accepts OpenAI's background mode with `background_options.completion_window`. Set `background: true` and a window of `2h` or `8h` and the request is billed 30% or 40% below Standard on GPT-6.2 Astra, GPT-6.2 Sol, GPT-6.1 Terra and GPT-6 Luna (`soonest` bills at Standard). Retrieve or cancel the job with `GET /v1/responses/{id}` and `POST /v1/responses/{id}/cancel`, or get a webhook when it finishes. Until it finishes, the job's worst-case cost is held against your balance and key limits. A new "Background responses" guide explains it all.
