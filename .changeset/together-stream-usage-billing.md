---
"@phaseo/gateway-api": patch
---

Requests served by Together are billed again. Since 19 October the gateway had stopped asking Together for usage on its streams, so every Together request reported 0 tokens and cost nothing, streamed or not. The gateway now sends `stream_options.include_usage` to Together and reads the token counts from its final usage chunk.
