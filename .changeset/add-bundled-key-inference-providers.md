---
"@phaseo/gateway-api": patch
---

Add Prime Intellect, Tenstorrent, KT Token Factory, DekaLLM, River, Pareto Inference, Pearl Research, Ant Digital, NEAR AI, DigitalOcean, Inceptron and Modal as OpenAI-compatible chat providers, and watch their model lists. Provider keys without a secret of their own now come from one `GATEWAY_PROVIDER_KEYS` secret, built at deploy time from the secret store, which keeps the gateway Worker under Cloudflare's binding limit; every provider's key lookup falls back to it. The model watcher now also lists io.net without a key, and tracks Pareto Inference and NEAR AI prices.
