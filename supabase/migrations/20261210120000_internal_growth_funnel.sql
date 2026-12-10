-- Internal Growth page (PHA-613): workspaces left out of growth metrics, and the weekly
-- funnel and 30-day revenue function the page reads. Adds one table and one function.

CREATE TABLE "private"."metrics_excluded_workspaces" (
  "workspace_id"  uuid                     NOT NULL,
  "reason"        text                     NOT NULL,
  "created_at"    timestamp with time zone NOT NULL DEFAULT now(),
  CONSTRAINT "metrics_excluded_workspaces_pkey" PRIMARY KEY (workspace_id),
  CONSTRAINT "metrics_excluded_workspaces_workspace_id_fkey" FOREIGN KEY (workspace_id) REFERENCES public.workspaces(id) ON DELETE CASCADE,
  CONSTRAINT "metrics_excluded_workspaces_reason_length" CHECK ((char_length(reason) >= 1) AND (char_length(reason) <= 200))
);

ALTER TABLE "private"."metrics_excluded_workspaces"
  ENABLE ROW LEVEL SECURITY;

COMMENT ON TABLE "private"."metrics_excluded_workspaces" IS 'Workspaces left out of growth and revenue metrics (test, demo or partner accounts), on top of every workspace owned by a Phaseo admin, which public.internal_growth_funnel always leaves out. Added by hand with a reason.';

CREATE OR REPLACE FUNCTION public.internal_growth_funnel (
  p_weeks integer DEFAULT 12
)
  RETURNS TABLE (
    week_start                 date,
    week_end                   timestamp with time zone,
    signups                    integer,
    new_workspaces             integer,
    first_keys                 integer,
    first_requests             integer,
    first_top_ups              integer,
    top_up_nanos               bigint,
    paying_workspaces_30d      integer,
    top_up_nanos_30d           bigint,
    subscriptions_active       integer,
    subscription_monthly_cents bigint
  )
  LANGUAGE sql
  STABLE
  SECURITY DEFINER
  SET search_path TO ''
  AS $function$
  -- One row per UTC week (Monday start), newest first; the current week ends now.
  -- Counted workspaces leave out every workspace owned by a Phaseo admin and those in
  -- private.metrics_excluded_workspaces; sign-ups leave out admin accounts.
  -- "First" columns count workspaces whose first standard API key (not the managed keys
  -- Chat and the Slack agent create), first successful
  -- request or first paid top-up happened that week. Paid top-ups are settled Stripe
  -- top-ups (promo codes and grants excluded), the same rule as the rate-limit ladder.
  -- The 30-day columns look back 30 days from the week's end; subscription columns
  -- count add-on subscriptions active now that started by the week's end (no history
  -- of cancellations is kept), at the monthly price of their quote, leaving out demos.
  with weeks as (
    select (date_trunc('week', now() at time zone 'UTC'))::date - (n * 7) as week_start
    from generate_series(0, least(greatest(coalesce(p_weeks, 12), 1), 104) - 1) as n
  ),
  bounds as (
    select
      w.week_start,
      (w.week_start::timestamp at time zone 'UTC') as starts_at,
      least(((w.week_start + 7)::timestamp at time zone 'UTC'), now()) as ends_at
    from weeks w
  ),
  admins as (
    select u.user_id from public.users u where u.role::text = 'admin'
  ),
  counted as (
    select w.id, w.created_at
    from public.workspaces w
    where not exists (select 1 from admins a where a.user_id = w.owner_user_id)
      and not exists (select 1 from private.metrics_excluded_workspaces e where e.workspace_id = w.id)
  ),
  first_key as (
    select k.workspace_id, min(k.created_at) as first_at
    from public.keys k
    where k.key_kind = 'standard'
      -- Chat and the Slack agent create these for themselves; they are not a customer's key.
      and k.name not in ('__chat_route_managed_key__', '__slack_agent_managed_key__')
    group by k.workspace_id
  ),
  first_request as (
    select r.workspace_id, min(r.created_at) as first_at
    from public.gateway_requests r
    where r.success is true
    group by r.workspace_id
  ),
  top_ups as (
    select cl.workspace_id, coalesce(cl.event_time, cl.created_at) as paid_at, cl.amount_nanos
    from public.credit_ledger cl
    where cl.ref_type = 'Stripe_Payment_Intent'
      and cl.kind in ('top_up', 'top_up_one_off', 'auto_top_up')
      and lower(coalesce(cl.status, '')) in ('paid', 'succeeded')
      and cl.amount_nanos > 0
      and exists (select 1 from counted c where c.id = cl.workspace_id)
  ),
  first_top_up as (
    select t.workspace_id, min(t.paid_at) as first_at from top_ups t group by t.workspace_id
  ),
  subs as (
    select s.created_at, coalesce(q.monthly_price_cents, 0) as monthly_price_cents
    from public.workspace_addon_subscriptions s
    left join public.workspace_enterprise_quotes q on q.id = s.quote_id
    where s.status in ('active', 'trialing', 'past_due')
      and (s.metadata ->> 'demo') is distinct from 'true'
      and exists (select 1 from counted c where c.id = s.workspace_id)
  )
  select
    b.week_start,
    b.ends_at,
    (select count(*) from auth.users au
      where au.created_at >= b.starts_at and au.created_at < b.ends_at
        and not exists (select 1 from admins a where a.user_id = au.id))::integer,
    (select count(*) from counted c where c.created_at >= b.starts_at and c.created_at < b.ends_at)::integer,
    (select count(*) from first_key f join counted c on c.id = f.workspace_id
      where f.first_at >= b.starts_at and f.first_at < b.ends_at)::integer,
    (select count(*) from first_request f join counted c on c.id = f.workspace_id
      where f.first_at >= b.starts_at and f.first_at < b.ends_at)::integer,
    (select count(*) from first_top_up f where f.first_at >= b.starts_at and f.first_at < b.ends_at)::integer,
    (select coalesce(sum(t.amount_nanos), 0) from top_ups t where t.paid_at >= b.starts_at and t.paid_at < b.ends_at)::bigint,
    (select count(distinct t.workspace_id) from top_ups t
      where t.paid_at > b.ends_at - interval '30 days' and t.paid_at <= b.ends_at)::integer,
    (select coalesce(sum(t.amount_nanos), 0) from top_ups t
      where t.paid_at > b.ends_at - interval '30 days' and t.paid_at <= b.ends_at)::bigint,
    (select count(*) from subs s where s.created_at <= b.ends_at)::integer,
    (select coalesce(sum(s.monthly_price_cents), 0) from subs s where s.created_at <= b.ends_at)::bigint
  from bounds b
  order by b.week_start desc;
$function$;

COMMENT ON FUNCTION "public"."internal_growth_funnel"(integer) IS 'Weekly growth funnel for the internal Growth page: sign-ups, new workspaces, first API key, first successful request and first paid top-up, plus paid top-ups and active subscriptions over the trailing 30 days (the MRR target). Leaves out admin-owned and excluded workspaces. Service role only.';

GRANT EXECUTE ON FUNCTION "public"."internal_growth_funnel"(integer) TO "service_role";

REVOKE ALL ON FUNCTION "public"."internal_growth_funnel"(integer) FROM "postgres";

GRANT EXECUTE ON FUNCTION "public"."internal_growth_funnel"(integer) TO "postgres";

REVOKE ALL ON FUNCTION "public"."internal_growth_funnel"(integer) FROM PUBLIC, "anon", "authenticated";
