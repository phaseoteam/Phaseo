# Web API Worker

This Worker owns the server-side API used by the Phaseo web application. It is separate from the public Gateway API and keeps authenticated application data out of browser-only code.

## Responsibilities

- serve cacheable public catalogue and reference data;
- authorize workspace and account reads and mutations;
- proxy authenticated playground requests;
- keep user, workspace, billing, and credential data private and uncached;
- apply route-specific validation, authorization, and cache policy.

For staff MFA enforcement, signed GitHub events and private Discord, Slack and email delivery, see [Admin access and private alerts](../../docs/operations/access-alerts.md).

The route implementation is under `src/routes`. Runtime bindings are declared in `src/env.ts` and `wrangler.toml`.

## Local development

Use non-production values in `apps/web-api/.dev.vars`, then start the Worker:

```bash
pnpm --filter @phaseo/web-api dev
```

Start the web application with its local Web API origin:

```bash
WEB_API_ORIGIN=http://127.0.0.1:8788 pnpm --filter @phaseo/web dev
```

Never use production credentials for local development or commit `.dev.vars`.

## Slack agent secrets

The Slack agent's settings routes (`/api/account/settings/slack*`) return 503 `slack_not_configured` until these are set:

- `SLACK_CLIENT_ID`, `SLACK_CLIENT_SECRET`: the hosted Phaseo Slack app's OAuth credentials (a company's own app works without them).
- `SLACK_STATE_SECRET`: signs the OAuth state and account-link tokens. The Slack Worker uses the same value.
- `SLACK_SECRETS_ENCRYPTION_KEY`, optional `SLACK_SECRETS_ENCRYPTION_KEY_VERSION` (default `v1`): encrypt bot tokens, the agent's gateway key and custom app secrets. The Slack Worker uses the same values.
- The gateway key hashing secret that web-api already needs to create keys.
- Optional `PHASEO_WEB_ORIGIN` (default `https://phaseo.app`): the origin of the OAuth redirect and the settings page.

Register `https://phaseo.app/api/account/settings/slack/oauth/callback` as the Slack app's redirect URL. The callback checks the browser's Phaseo session cookie, so it only completes on the origin where people sign in.

When a workspace installs the Slack agent or uninstalls it in Phaseo settings, web-api posts a short alert (workspace, Slack team, hosted or company app, who did it with their email masked) to the internal Discord channel in `DISCORD_SIGNUP_WEBHOOK_URL`, the one that already gets signups and account deletions. Without it there is no alert. The alert runs after the response and its failures are only logged. The Slack Worker sends the same alert when the app is removed inside Slack, if it has the same secret (see `apps/slack/README.md`).

Phaseo admins see every installation, with this month's people, answers, estimated charge and model spend through its key, at `/internal/slack-agent` (`GET /api/internal/slack-agent/installations`, summed by `list_slack_agent_installations`).

## Validation

```bash
pnpm --filter @phaseo/web-api lint
pnpm --filter @phaseo/web-api test
pnpm --filter @phaseo/web-api build
```

## Public database load

Apply migration 20261230094500 before deploying the Worker. The new indexes can briefly block catalogue writes. The migration prepares the current Artificial Analysis release of each major version, and later publications populate the projection in the publishing transaction. Keep the old RPCs through the rollback window.

The first monitor or benchmark directory request builds a snapshot. Concurrent builders for that report share a transaction lock. The next read rebuilds on a revision change or after 15 minutes. If the revision changes during a build, the caller receives the result but the database does not cache it. Individual model sections share revision checks for one minute per Cloudflare location. Visibility checks share only in-flight work. Existing HTTP cache lifetimes still apply.

Apply migration `20261230120000` before deploying the Worker. The old Worker can still call the one-argument revision RPC after rollback. Single-model pricing uses the model's routes, variants, capabilities, SKUs and meters plus shared provider inputs. Multi-model sources and the monitor use the aggregate pricing revision. Subscription plans and benchmark rankings have independent revisions. A stealth route can change benchmark eligibility. Gateway metadata reuses all-tier pricing unless provider redaction requires separate tier reads.

Grafana `web.request` events carry per-request counters for revision-validated payloads. Sum `cache_hit` and `cache_miss` by route to calculate hit rate. `cache_invalidated` counts the subset of misses with an existing entry on a different revision. Cold and evicted entries are misses. `cache_coalesced` counts requests sharing an in-flight load. `cache_fallback`, `cache_unconfirmed` and `cache_write_error` track unavailable revisions, unverified downloads and failed cache writes. Missing counters mean zero. Exclude the first warm-up period after deploying a new cache format.

Deploy migration `20261230154000` before web-api. The `monitor_compact` snapshot inherits licences before filtering external-only routes and carries features and parameter names. The Worker masks stealth identities before sharing one revision-checked copy per location for up to 15 minutes. The previous `monitor` format remains available for rollback. A metadata timeout does not cancel another caller's shared download.

Organisation pages reuse a warm full catalogue or request a filtered payload on a miss. Version 5 of the rows cache stores computed card prices and hover details. Text-and-Decisions cards still need their operation-specific prices before normalisation. Cold full-catalogue reads still transfer the original meter data. Compare complete Supabase metering buckets by route and target after warm-up.

The EGRESS_BATCHES Durable Object combines web API meter submissions for up to one additional minute. Counts are best effort. Compare complete ten-minute buckets from private.supabase_egress_meter for the web-api worker over comparable traffic windows. Track calls and bytes separately. Compare deltas in pg_stat_statements for execution time and temp_blks_written, including both old and new RPC names. Discard intervals spanning a statistics reset.

When PLATFORM_TELEMETRY_ENABLED is true and the Grafana OTLP endpoint and authorization are configured, the minute cron exports database.memory events. Check ram_available_bytes, committed_bytes, swap_free_bytes, and the changes in swap_in_pages, swap_out_pages and oom_kills within a single boot_seconds value. A changed boot time resets counters. An error event means no sample was available. Grafana controls retention.

To roll back application reads, restore the prior Worker code while retaining the registered Durable Object class and migration history. Leave the additive SQL in place. Restore the prior Artificial Analysis reader with a forward migration if its projection is faulty.
