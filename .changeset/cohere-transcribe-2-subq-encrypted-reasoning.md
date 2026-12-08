---
"@phaseo/gateway-api": patch
---

SubQ Savant's opaque reasoning token (`rt1.0.…`) is no longer shown as readable reasoning text. Chat clients get it as a sealed `reasoning.encrypted` entry in `reasoning_details` (format `subquadratic-v1`), and Responses clients get it as the reasoning item's `encrypted_content`. This works for streaming and non-streaming. SubQ documents no way to send reasoning back, so the gateway never replays the token upstream.

Cohere Transcribe now uses Cohere's native `/v2/audio/transcriptions` endpoint and supports `cohere-transcribe-2.0` and `cohere-transcribe-2.0-nano`. These models detect the language automatically when `language` is omitted or set to `auto`. They also return word timestamps (`timestamp_granularities: ["word"]` with `verbose_json`) and accept the new `transcript_mode` parameter (`verbatim` or `clean`). Parameters Cohere does not support now return a 400 before the upload.
