---
"@phaseo/gateway-api": minor
"@phaseo/web": patch
---

ScaleDown Compress works on Chat Completions and Responses without an output-token limit: earlier messages and the system prompt are the context to shorten, the last user message is the question, and `provider_options.scaledown.rate` sets how much to remove. Messages requires an output-token limit and is not supported.
