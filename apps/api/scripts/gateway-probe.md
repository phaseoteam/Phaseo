# Production gateway probe

Use a dedicated, revocable API key from a performance workspace with no customer data or BYOK credentials. Set the gateway Worker binding `GATEWAY_PROBE_KEY_ID` to its database key ID (not the bearer secret). An absent binding disables the route. Remove the binding and revoke the key after testing. The key is a normal API key and must stay private.

From apps/api, inject the corresponding secret as `GATEWAY_PROBE_KEY` and a priced chat model ID as `GATEWAY_PROBE_MODEL` through the local secret manager. Run `node scripts/gateway-probe.mjs` for a single smoke check. The runner sends only a bodyless POST to the fixed production probe path. It rejects redirects and never retries.

With production monitoring open, set `GATEWAY_PROBE_RPS` to a ceiling from 1 to 1000. The runner ramps in five-second stages with two-second pauses. Stop with Ctrl+C if customer errors, latency, database memory pressure or swap activity rise. The runner stops on an error, unexpected response, latency above one second, stage p95 above 500 ms, scheduling lag above 100 ms or 128 in flight.

Compare completed throughput, cache counts, gateway errors and Supabase context RPC counts before, during and after the run. One hot key/model can be served from cache. Request rate is not database query rate. This probe checks API key authentication, context, credit and key limits, candidate construction and pricing card availability. It skips final selection, provider execution, generation recording, billing and settlement. Normal cache and telemetry writes can occur.

The runner opens an HTTP/2 session before measuring requests and rotates between drained stages if the next stage would exceed 9,000 requests on the connection and reports connection setup separately. Each stage reports its slowest successful response with gateway timings in milliseconds. Private-model loading overlaps version checks and context reads, so phase durations are not additive. Unexpected disconnects stop the run. The summary distinguishes scheduling lag, the in-flight cap and transport failures, including GOAWAY when available.

Connection setup reports cumulative DNS, TCP and TLS milestones where the socket emits them. Stage summaries show p50/p95/p99 elapsed time, p95 timed handler duration, and p95 of each request's elapsed time minus its handler duration. This residual includes network, scheduling, Worker startup and request processing outside the timed handler. It cannot isolate any of them. The probe omits real inference and settlement.
