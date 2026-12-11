---
"@phaseo/gateway-api": minor
"@phaseo/sdk": minor
---

`/v1/responses` now accepts OpenAI's background mode with `background_options.completion_window`. Send `service_tier: "flex"` with a window of `2h` or `8h` and the request runs in the background, billed 30% or 40% below Standard on GPT-6.2 Astra, GPT-6.2 Sol, GPT-6.1 Terra and GPT-6 Luna (`soonest` bills at Standard). Model pages list these as Flex 2h and Flex 8h. A window implies `background: true`, and Phaseo sends OpenAI the Standard tier it needs for the discount. Retrieve or cancel the job with `GET /v1/responses/{id}` and `POST /v1/responses/{id}/cancel`, or get a webhook when it finishes. Until it finishes, the job's worst-case cost is held against your balance and key limits. A new "Background responses" guide explains it all.
