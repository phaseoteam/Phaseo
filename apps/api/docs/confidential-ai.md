# Confidential AI transport

The `confidential-ai` text executor sends Chat Completions through a C8s tunnel.
Phaseo still handles plaintext for protocol translation, enforcement and billing.
Attestation verifies the upstream connection. It does not identify the individual GPU
or produce a signed receipt for a generation.

## Activation

Keep routing disabled until an authenticated streaming and non-streaming smoke
test has confirmed usage and model availability. The planned catalog route maps
`deepseek/deepseek-v4.1-flash-1017` to `deepseek-ai/DeepSeek-V4.1-Flash-1017`.
Use the catalog control plane for pricing, capabilities and activation.

1. Follow the [published-chain verification guide](https://confidential.ai/docs/inference-api/integrating-into-routers).
   Verify the signed release bundle and Trust Authority manifest. Set
   `CONFIDENTIAL_AI_TA_IMAGES` to the derived schema v2 JSON and
   `CONFIDENTIAL_AI_OPERATOR_KEYS` to the operator public key PEM obtained
   independently from Confidential AI. Do not bootstrap either value from the live router.
2. Provision `CONFIDENTIAL_AI_SESSION_KEY` as a Worker secret containing 32 random
   bytes encoded in standard base64. Use separate keys and pins per environment.
   Only the Worker owning the Durable Object needs these three bindings.
3. Provision `CONFIDENTIAL_AI_API_KEY` on each gateway handling managed requests.
   Deploy the owning gateway migration before regional gateways. Staging owns
   its own namespace. Both regional bindings use the primary gateway coordinator.
4. For requests that must use this transport, set
   `"provider": {"only":["confidential-ai"],"allow_fallbacks":false}`.
   Normal routing policies can otherwise select a different provider.

## Operation

The first request starts one private Durable Object per environment. It verifies
Intel collateral, the published chain, measured policy and fresh session binding.
The collateral relay at `confidential.ai/api/try/tdx-collateral` supplies Intel-signed
data. If the relay or verification fails, a new session cannot be established.

The coordinator encrypts the session with AES-GCM and binds it to the trust
configuration. Only trusted gateway code may access this namespace. A shared
session grants access to all traffic on that channel. Never log its contents.
Each request gets a holder from the coordinator and streams directly from the
router. Requests never fall back to ordinary HTTPS within this executor.

A Durable Object alarm checks the encrypted health endpoint every three minutes
and rotates ten minutes before the five-hour limit, sooner for shorter TTLs.
The alarm continues even without inference traffic. Removing the trust settings
prevents further session use. Rotating the wrapping key or pins forces fresh
attestation. A rejected channel is discarded without replaying the failed prompt.

For smoke testing, verify that the expected provider handled both response modes,
the terminal usage event is billed once, and a deliberately wrong staging pin
blocks the request. Keep API keys, session secrets and prompts out of logs.
