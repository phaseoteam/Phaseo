---
"@phaseo/web": patch
"@phaseo/gateway-api": patch
---

The ScaleDown quickstarts now show working requests. Summarize sends the text to summarize, Extract sends a JSON schema, and Toolcall sends tools, each in the shape Chat Completions, Responses and Messages expect. ScaleDown Extract now accepts requests through `/v1/messages`, where the JSON schema is always strict. ScaleDown Classify-1 now accepts structured `state` on `/v1/decisions` and sends it upstream as JSON text, so it no longer returns 422.
