# Local gateway load test

Run from `apps/api` with `PHASEO_LOCAL_LOAD=1 pnpm exec vitest run tests/aimock/gateway-load.spec.ts --reporter=default`. In PowerShell, set `$env:PHASEO_LOCAL_LOAD = "1"` before invoking pnpm. Without the flag the test runs one smoke request.

The test drives the Worker fetch entrypoint in process. Each POST passes through the chat route, request schema, text pipeline, Together adapter, internal fake provider and response encoder. The fixture replaces authentication, account policy, provider selection, billing and persistence. All fetch calls are intercepted. The test accepts no external target or provider credentials. It does not measure internet latency, Cloudflare limits, database capacity or real inference.

After warm-up, the test schedules 100 requests/s for two seconds, 500 for four seconds and 1,000 for 30 seconds. Each synthetic reply has two four-character units and about 164 ms of simulated delay. Latency includes scheduling delay. Throughput includes draining the last requests. Peak RSS includes the Vitest process.

Stop issuing requests on errors, unexpected fetches, 1,000 in flight, one second of scheduling backlog or 1,536 MiB RSS. The test requires zero failures, p99 below one second and over 950 completed requests/s in the final stage. Use a quiet machine and compare runs on the same hardware.

## Full request path

Run `pnpm exec vitest run tests/aimock/gateway-path.spec.ts` for a four-request smoke test, or set `PHASEO_LOCAL_LOAD=1` for 1,000 requests in batches of 20. This is a concurrency test, not a requested rate. It uses two synthetic keys across two workspaces, buffered and streaming clients, real request validation, auth, routing, a Together executor, response handling and accounting logic. KV, database, quota counter, audit sink and charge persistence are in memory. All external fetches are blocked. The in-process client measures headers, first body byte and completion including simulated provider delay. The first batch includes module initialization. Tests verify one positive charge and one audit per successful response.

The full test also injects a 521 on a third key and requires a 503 with a two-second retry delay, no additional executor call and no additional charge. The reported completion rate includes draining background work and the cold first batch. Context misses count reported reasons. Missing reasons alone do not establish cache hits.

## Reading the production timeline

Use the existing audit detail metadata field `response_timeline`. Step durations overlap. Route loading, quota, authentication preparation, key lookup, key database access and version reads are nested work. Do not sum the steps. A context miss reason identifies the missing segment or failed read. It cannot distinguish a version change from expiration or eviction. The spend path identifies how the decision was obtained.

Milestones are milliseconds from Worker receipt except `upstream_headers_ms`, which measures the upstream wait. First output and a successful stream write are separate events. The latest write is the last observed at the time of the audit snapshot. Encoding and charge completion do not prove client receipt or successful payment. Check settlement status separately. Disconnect timing is available only when observed before the snapshot. Early failures may lack a pipeline context.

Compare equal traffic windows by route, stream mode, colo, version and cache state. Record Worker CPU milliseconds, KV operations by type, Durable Object requests and duration, and log volume per successful request. Include retries in costs. Check account-wide allowances before converting usage to invoice impact. Additional metadata increases audit bytes and stream timing adds CPU work. No separate telemetry request is needed.
