# Local gateway load test

Run from `apps/api` with `PHASEO_LOCAL_LOAD=1 pnpm exec vitest run tests/aimock/gateway-load.spec.ts --reporter=default`. In PowerShell, set `$env:PHASEO_LOCAL_LOAD = "1"` before invoking pnpm. Without the flag the test runs one smoke request.

The test drives the Worker fetch entrypoint in process. Each POST passes through the chat route, request schema, text pipeline, Together adapter, internal fake provider and response encoder. The fixture replaces authentication, account policy, provider selection, billing and persistence. All fetch calls are intercepted. The test accepts no external target or provider credentials. It does not measure internet latency, Cloudflare limits, database capacity or real inference.

After warm-up, the test schedules 100 requests/s for two seconds, 500 for four seconds and 1,000 for 30 seconds. Each synthetic reply has two four-character units and about 164 ms of simulated delay. Latency includes scheduling delay. Throughput includes draining the last requests. Peak RSS includes the Vitest process.

Stop issuing requests on errors, unexpected fetches, 1,000 in flight, one second of scheduling backlog or 1,536 MiB RSS. The test requires zero failures, p99 below one second and over 950 completed requests/s in the final stage. Use a quiet machine and compare runs on the same hardware.
