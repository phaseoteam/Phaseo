---
"@phaseo/gateway-api": patch
---

Add Prime Intellect, Tenstorrent, KT Token Factory, DekaLLM, River, Pareto Inference, Pearl Research, Ant Digital, NEAR AI, DigitalOcean, Inceptron and Modal as OpenAI-compatible chat providers, and watch their model lists. Their keys come from one `GATEWAY_PROVIDER_KEYS` JSON secret instead of a binding each, which keeps the gateway Worker under Cloudflare's binding limit. The model watcher now also lists io.net without a key, and tracks Pareto Inference and NEAR AI prices.
