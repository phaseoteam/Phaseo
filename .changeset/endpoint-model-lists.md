---
"@phaseo/gateway-api": minor
---

Add model lists next to each API: `GET /v1/embeddings/models`, `GET /v1/rerank/models`, `GET /v1/audio/speech/models`, `GET /v1/audio/transcriptions/models` (plus `GET /v1/audio/transcriptions/models/{author}/{slug}` for one model) and `GET /v1/images/models` (generation and edits). Each returns the models usable on that API with Phaseo model ids, and for each provider its price per meter on that API, supported parameters (with `parameter_specs`), input and output modalities and endpoints; context and output token limits are included when known. Pass `params` to keep only providers supporting a parameter. The lists are read from the same cached catalogue as `GET /v1/models`, carry an `ETag`, and answer `If-None-Match` with `304`. `GET /v1/videos/models` items now also carry `input_modalities`, `output_modalities` and model-level `parameter_specs`, and each provider its modalities.
