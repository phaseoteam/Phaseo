---
"@phaseo/gateway-api": patch
---

Gemini Live Translate realtime sessions can start: a translate model's price card now only needs the audio input and output prices Google publishes, instead of failing with `realtime_price_card_missing` for missing text rows. Text tokens on a translate call still go to billing review rather than being billed at $0.
