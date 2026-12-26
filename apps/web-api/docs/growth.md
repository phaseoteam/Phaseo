# Phaseo Growth & Revenue

[Open PostHog](https://eu.posthog.com/project/81404/dashboard/1244904) for the 2027 Q1 subscription target of $100 monthly. Use Supabase to reconcile payments. PostHog collects analytics with a public write key, so its charts should never determine balances or entitlements.

## Refresh

The production web API uses its existing cron at 03:37 UTC. Apply the migration for the service-role-only `posthog_growth_weekly` function before enabling the worker. Each run reads only 12 aggregate rows covering the current week and 11 preceding weeks and posts one aggregate `phaseo_growth_weekly` event per Monday. No user or workspace identifiers, prompts, keys or payment references go into the payload. PostHog uses a fixed reporting identity with person processing off. Filter this event out of general user counts.

The dashboard reads the latest snapshot per week with `argMax`. Never sum repeated snapshots. The MRR tile shows the latest refresh timestamp. If older than 26 hours, check the web API logs for `growth_refresh_failed` and confirm PostHog ingestion. The next scheduled refresh recomputes the window. A read failure skips publication, leaving the last known numbers intact.

## Counting rules

- Weeks start Monday 00:00 UTC and end just before the following Monday or the run time. The newest week is partial.
- Signups count created non-admin user profiles. Workspace measures require a current non-admin owner. Set `GROWTH_EXCLUDED_WORKSPACE_IDS` on the worker to comma-separated workspace UUIDs for additional verified test, demo or partner accounts. Exclusions are retrospective within the refresh window. The signup count is account-based and independent of workspace exclusions.
- Weekly firsts use the earliest retained standard key (excluding managed Chat and Slack keys), successful gateway request (excluding fake-provider), or settled top-up per workspace. These are occurrence counts. Conversion uses only workspaces created in the same UTC week as the milestone. Late-week signups have less time to convert.
- Retention counts workspaces with successful usage in consecutive weeks divided by the preceding week's active workspaces. The source is private daily usage, which can lag or omit historical requests. A zero denominator produces a blank percentage.
- Credited top-ups measure funds added after applicable fees. Count positive paid or succeeded Stripe payment intents for one-off and automatic credit purchases. Divide ledger nanos by one billion for USD. Exclude grants and promos. No refund netting. The payer count uses distinct workspaces over the same trailing 30 days.
- MRR uses active, non-demo add-on subscriptions with provider subscription IDs. Divide quoted monthly cents by 100. Unpriced subscriptions are counted separately and contribute nothing until priced. Never reconstruct historical MRR from current subscription status.
- Website metrics come from consented phaseo.app browser events. Visitor counts use distinct browser identities. Do not divide server totals by browser totals and treat that as a cohort conversion rate.

Weekly top-up amounts, payer counts and first-payment milestones exclude credit_ledger rows marked is_test. Wallet history retains these entries.
### Stripe reporting rollout

1. Pause the weekly growth export and sandbox checkout creation and drain pending test payments and retries. Disable delivery to the sandbox webhook only and wait for in-flight handlers to finish. Keep live payments enabled. Record the UTC cutoff.
2. Apply both Stripe reporting migrations, then deploy the new webhook to all instances. Keep sandbox delivery paused during any rollback to an older handler.
3. Before resuming, compare Stripe test-mode successes since the reconciliation snapshot with the ledger by PaymentIntent ID. Confirm every credited test payment has is_test set. If any are missing the flag, keep reporting paused and reconcile those exact references through a reviewed data correction. Replaying a paid intent does not change its classification.
4. Subscribe the live and sandbox endpoints to payment_intent.canceled. Restore sandbox delivery, resend missed sandbox events to the new handler and verify the resulting flags before reopening sandbox checkout. Recheck any live cancellations during the deployment window. Resume weekly exports after verification.
