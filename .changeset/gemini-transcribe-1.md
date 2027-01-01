---
"@phaseo/gateway-api": patch
---

Add Google's Gemini Transcribe 1 (`google/gemini-transcribe-1`) to `/v1/audio/transcriptions` on Google AI Studio. It takes the same options as Gemini 3.5 Transcribe, and custom vocabulary (`keywords` / `context_bias`) can now be combined with diarization and word timestamps on this model.
