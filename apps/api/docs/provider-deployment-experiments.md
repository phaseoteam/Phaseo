# Provider Hub rollout

The simulator runs locally. Two independent settings control price publication and deployment experiments. Both are off by default.

## Staging checklist

1. Use an isolated catalogue, test users and synthetic upstream deployments. The checked-in web API staging and production configurations share a Supabase URL. Verify the database target and credentials before enabling writes. Keep publishing disabled in shared previews.
2. Install the gateway first. Its SQLite Durable Object migration creates `ProviderExperimentDurableObject`. The web API binds to that class on the corresponding gateway Worker. Deploy the web API after the class exists, then the web app. No public experiment endpoint is required on the gateway.
3. For price tests set `PROVIDER_HUB_PUBLISH_ENABLED=true` on the isolated web API. Sign in with an approved, active provider editor. In **Provider Hub**, select a model and tier, simulate a rate change and open **Review price change**. Cancel once and check the catalogue is unchanged. Publish a fresh review and compare the catalogue audit entry, public pricing RPC and gateway price card. Repeat for a managed offer and a feed override. Exercise concurrent edits and failed sync. Verify an unauthorised account cannot publish.
4. For experiments register one verified pair on the gateway. Use a provider owner or admin to start at 1%. Send synthetic non-streaming chat requests with stable session IDs, verify the actual upstream deployment and compare charges for identical usage. Test repeated sessions, unrelated workspaces, pins, streams, fallback and controller failure. Inject five B failures and verify rollback. Start a new run and test a standard price change. Confirm subsequent requests go to A.
5. Verify per-offer request volume, controller latency, storage and reporting coverage before expanding traffic. The pilot uses one object per provider and model. The default gateway and staging gateway have bindings. Other Workers remain outside the pilot.

## Register a deployment pair

Set `PROVIDER_EXPERIMENT_PAIRS` to a JSON string on the gateway. The following example uses fictional aliases.

```json
[{"provider":"compute","model":"lab/atlas","control":"atlas-a","challenger":"atlas-b","revision":"v1"}]
```

The control must match the public standard offer's upstream slug. Use one pair per provider and canonical model. Increment the revision (up to 24 characters) whenever the deployments change, including when re-registering a removed pair. Stop active runs first. Removing the pair disables assignment immediately on Workers with the new configuration.

Operators must verify both selectors reach the same model through the approved adapter. Check tokenizer, metering, context, parameters, output quality, privacy, cache isolation, safety, credentials and region with synthetic probes. Check the adapter honours the selector and preserves the public model identity. Providers cannot submit arbitrary URLs or change either selector. For different models use customer-controlled Dynamic Routes.

## Traffic and measurement

Only initial, weighted, managed standard chat calls with a stable session or prompt cache key are eligible. Existing pinned sessions stay outside new enrolment. A split applies to new eligible sessions after the provider has won the request. A and B share provider health, quotas and the admitted price card. Retries within the same executor attempt keep their deployment. No traffic is mirrored. An unavailable controller leaves the normal selector in place.

Each run has a fixed split. Starting again clears the previous sample set. The controller records scoped request and session digests, timing and outcomes. It keeps the latest aggregate report when it clears samples 14 days after launch. It records actor, time, action and run for state changes. A missing outcome counts against reporting coverage.

- A test expires after seven days. Five failures among the last 20 reported B assignments stop a running test.
- Manual promotion requires at least 100 first-request outcomes per arm, 99% reporting coverage in each arm and an allocation within 3.29 standard deviations of plan. Both request and first-request success rates for B must be within one percentage point of A or better. B's successful p95 duration must be at most 110% of A's.
- The 95% interval estimates the difference in first-request success rates using Newcombe's method with Wilson bounds. It assumes independent sessions. Repeated checks and correlated workspaces limit inference. Choose a sample size and comparison window in advance. The threshold permits review and makes no claim of superiority.
- Promotion sends eligible traffic to B and freezes the comparison. Continue monitoring ordinary provider health and use **Roll back to A** to revert. The seven-day limit and experiment failure threshold apply only during the test.

## Price publication

Only existing, flat USD text rates can be edited here. The server rechecks the catalogue version, current prices and meter units. A managed catalogue edit uses the existing versioned save. A remote edit overrides individual feed rates until restored in **Your models**. Workload and performance fields never enter the mutation. Both deployments always use the same rates. Output length and cache use may still change the bill.

Publishing standard prices stops a test or promotion before saving. A failed save leaves it stopped. A price card change from another source ends the run on the next eligible dispatch that sees the change. Keep the controller available for standard publication. A pending sync means the edit was saved but public rates have yet to be verified. Check the catalogue sync status before retrying. Gateway cards can remain cached for 60 seconds, and overall propagation can take longer.

To disable future simulator writes, remove the web API flag. To reverse a published price, review and publish the previous rates or restore the feed values. Removing the flag does not revert committed changes.
