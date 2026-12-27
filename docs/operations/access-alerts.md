# Admin access and private alerts

The Web API can enforce MFA on staff tools and send alerts to private Discord and Slack webhooks and a single email address. Configure production and staging separately. Deploying the code alone does not turn on delivery or mandatory MFA.

## Rollout

1. Confirm the current platform admins and remove access that is no longer needed through the normal access review. Each remaining admin should enrol an authenticator, verify a fresh sign-in and confirm a recovery path. Keep an independent emergency recovery contact.
2. Choose restricted destinations. Check channel membership, external guests, mailbox forwarding and notification settings. Set the following **Worker secrets** on the intended Web API environment. Never reuse a public announcement webhook. Never put the values in a PR or log.
3. Test in staging with a test admin and approved test destinations. Check one shared reference across all three destinations. Open another staff page in the same session and confirm there is no duplicate. Use a new session and confirm a new reference. Check that a non-admin gets denied and produces a separate alert.
4. Enable production delivery with the approved destinations and verify receipt. Keep MFA enforcement off until every admin has verified enrolment and recovery. Set `PLATFORM_ADMIN_REQUIRE_MFA` to `true` in staging first. Verify that admin access requires both a verified factor and an AAL2 session, that ordinary workspace roles still work and that settings remain reachable for enrolment. Then enable production enforcement with explicit approval. If emergency recovery is required, restore the previous flag through an independently authenticated Cloudflare administrator and record the change.
5. Separately, the GitHub organisation owner should verify a second sign-in method and offline recovery codes, review members and outside collaborators, then enable organisation-wide two-factor authentication in GitHub's authentication security settings. The Worker flag only controls Phaseo staff access.

| Secret | Purpose |
| --- | --- |
| `SECURITY_DISCORD_WEBHOOK` | Private discord.com channel webhook |
| `SECURITY_SLACK_WEBHOOK` | Private hooks.slack.com incoming webhook |
| `SECURITY_ALERT_EMAIL` | Single monitored recipient. Requires a verified sender for security@phaseo.app |
| `SECURITY_RESEND_API_KEY` | Sending-only key restricted to phaseo.app. Falls back to `RESEND_API_KEY` if unset. |
| `SECURITY_GITHUB_WEBHOOK_SECRET` | Unique high-entropy signing secret for the GitHub organisation webhook |

Omit a destination to disable it. Allow for outstanding retries when changing destinations. Removing a destination prevents new sends to it. Treat webhook URLs as credentials and rotate them if exposed.

## Sign-in and admin changes

- The website reports invalid password credentials and failed MFA verifications over its private Web API binding. Five failures in a ten-minute window starting at the first failure trigger an alert. Each submitted address or MFA account has a separate counter and a 15-minute cooldown. Password alerts can include addresses without an account. The address reference is the first 16 hex characters of SHA-256 of the lowercase hex SHA-256 of the trimmed, lowercased address. Keep these references private. Direct Supabase calls, OAuth failures, provider throttling and outages are outside these counters.
- With the account sessions feature enabled, a first browser record for a session under an hour old can trigger a new admin browser alert if another device was recorded over an hour earlier. Browser storage resets can look like a new device. A missing browser record can hide one.
- Every five minutes the Web API compares platform admin references with its previous complete snapshot. Verify the initial list independently. Changes reversed between checks can be missed. A failed read, incomplete response or more than 20 admins triggers a monitoring warning at most hourly. Check Worker logs for `security_admin_monitor_failed`. A stopped scheduler needs independent monitoring.
- The same job checks admin sessions created in the last hour against older unexpired sessions with known countries. It needs a country recorded for both sessions. VPNs, travel and changes to a session's last observed country can cause alerts. No location or device details go to the channels.

These signals use the existing alert destinations and do not change sign-in decisions. Check for `security_sign_in_signal_failed` after both Workers deploy. Use isolated test destinations and simulated events when exercising the rules.

## GitHub events

After configuring the signing secret and at least one destination, an owner can create a JSON organisation webhook for phaseoteam at `https://phaseo.app/api/internal/security/github`. Use the matching signing secret and leave TLS verification enabled. Select the supported events available to the organisation.

- Organisation membership, collaborators, team creation, team membership and team repository access
- Deploy keys, branch protection rules and repository rulesets
- Repository creation, renaming, visibility, transfer, deletion, archival and unarchival
- Personal access token requests

The receiver verifies the raw body with GitHub's SHA-256 signature. A 202 means queued or deduplicated. A 204 includes pings and ignored actions and does not prove notification delivery. Inspect recent deliveries after setup. Redeliver failed events after restoring service. A signed event with no configured destination receives a 503. Use a controlled membership change in a test repository for an approved end-to-end exercise.

## Infrastructure access

The Infrastructure access monitor workflow runs on main every 15 minutes. GitHub can delay scheduled jobs. Only that workflow in the production-database environment can submit reports. GitHub signs a short-lived identity token with the report digest in its audience. The receiver checks the signature, repository, owner, environment, workflow and branch. No provider credentials or raw audit entries are sent to the Web API.

- **Cloudflare** uses an account token with only Audit Logs Read, stored as `PHASEO_CF_AUDIT_READ` in the production-database environment, and the repository account ID. The job reads the last two hours of Audit Logs v2, following up to ten pages of 1,000 entries. It reports matching authentication activity, failed actions, membership, credential, DNS and protection changes, deletions and other dashboard writes. Routine successful API deployments are outside these rules. Check the Phaseo account audit log around the reported UTC time to identify the actor. The feed may omit sign-ins or other events. An overflow warning means more than 100 matching events or an incomplete read.
- **Supabase** uses the existing production-database management credential to read organisation membership. Compare the initial list with approved access and investigate changed roles, removed or added members and disabled MFA. References use the first 16 hex characters of SHA-256 of the organisation member ID. Unknown role names are hashed. Changes reversed between checks can be missed. Pro does not include the full Platform Audit Logs feed.
- **Failures** trigger a channel warning and a failed workflow run. A missing report triggers an alert after two hours from the last accepted report, repeating every six hours. This timer starts with the first accepted report. Check the first successful run after deployment, the initial Supabase access alert and any GitHub Actions failures. A disabled Worker or broken delivery path needs separate monitoring. To rotate the Cloudflare token, replace the environment secret, confirm a successful run and revoke the old token.

When Cloudflare collection stops for longer than two hours, the next complete scan cannot recover earlier events. Review the Phaseo account audit log manually for the UTC interval in the gap alert, including membership, credential and security changes. If no previous complete scan exists, start from the last independently verified time. Review Supabase access separately because a current membership snapshot cannot reconstruct temporary changes.

The receiver commits observations and pending notices together. Failed handoffs to the delivery queue retry after a minute. Check Worker logs for `security_infrastructure_enqueue_failed` if reports succeed but alerts are delayed.

## Responding to an alert

- Compare the time, action and actor with expected activity. For Phaseo, match the account reference against the first 16 lowercase hex characters of SHA-256 of the Supabase user UUID in an authorised internal tool. Review the account's Auth sessions and staff activity. For GitHub, review the organisation audit log and the signed delivery details.
- For an unexpected change, preserve timestamps and event references, revoke affected sessions and credentials from a trusted device, review subsequent changes and follow the [incident procedure](incident-response.md). Keep account details out of public updates.
- Each alert is queued in a Durable Object. Failed destinations retry after 30 seconds, two minutes, then five minutes. Check the Web API telemetry event `security.alert.delivery` for failed channels. Alert on terminal failures through a separate monitoring route. Acceptance by a provider cannot prove that someone read the alert.
- Admin sessions are observed on dashboard layout or staff access, once per session and MFA state per 24 hours. Signed-in non-admin denials and missing session IDs use a 15-minute account window. GitHub redeliveries of the same body are deduplicated for 24 hours. These windows are for delivery control, not long-term audit retention.

## Scope

The guard covers Web API staff checks for internal tools, credits, model administration and provider catalogue overrides. Scheduled price jobs recheck roles separately. This does not change Supabase database policies or workspace permissions. Alerts do not cover every login, anonymous request, session reuse, or every change made directly in provider consoles. Provider account sign-ins and recovery changes require each provider's own security notifications or audit stream. Keep those active independently of Phaseo.
