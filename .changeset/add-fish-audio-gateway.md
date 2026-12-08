---
"@phaseo/gateway-api": patch
---

Add Fish Audio as a native gateway provider: audio.speech through `/v1/tts` (S3 Pro, S2.1 Pro, S2 Pro, S1; billed per UTF-8 byte) and audio.transcription through `/v1/asr` (Transcribe 2 Pro and Transcribe 1; language hint, keyterms, word timestamps and diarization; billed by reported duration). Unknown model names are refused before the call, because Fish Audio silently falls back to an older model for them. The key comes from GATEWAY_PROVIDER_KEYS (FISH_AUDIO_API_KEY).
