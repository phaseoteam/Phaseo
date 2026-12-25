-- phaseo:allow-destructive-migration reason: At settlement the rollup function replaces only the locked request's 3D pricing and usage meters or video duration, preventing duplicate measurements on retry. No rows are deleted at migration time.
CREATE OR REPLACE FUNCTION private.budget_spend_items (
  p_workspace_id        uuid,
  p_since               timestamp with time zone,
  p_key_ids             uuid[] DEFAULT NULL::uuid[],
  p_exclude_request_ids text[] DEFAULT '{}'::text[],
  p_exclude_charge_ids  text[] DEFAULT '{}'::text[]
)
  RETURNS TABLE (
    key_id uuid,
    at     timestamp with time zone,
    active boolean,
    nanos  bigint
  )
  LANGUAGE sql
  STABLE
  SET search_path TO ''
  AS $function$
  -- The spend that counts toward workspace and department budgets, one row per item, shared by
  -- gateway_workspace_budget_status and private.department_budget_usage (and so the spend-limit
  -- seed). A budget's usage is the sum of nanos over rows that are active or at/after its period
  -- start. p_key_ids limits the rows to those keys (NULL: the whole workspace). p_since (NULL: all
  -- time) bounds the history read, written as created_at >= coalesce(...) so partitions of
  -- gateway_requests are pruned under generic plans; active holds are returned whenever they were
  -- made. The SpendLimit Durable Object counts an admission it holds from memory and lists both
  -- its ids: p_exclude_request_ids leaves out request rows by request id, p_exclude_charge_ids
  -- charge rows by billing request id.
  --
  -- * Requests: every gateway_requests row with a positive cost, whether or not it succeeded (a
  --   cancelled or failed request can still be charged), read as two disjoint parts so each uses
  --   its partial index, except excluded request ids, the batch_hold_usage rows of a hold that
  --   is still active, which the hold itself counts, and rows whose money movements replace them
  --   (private.unbilled_spend counts the movements): a request charged in steps, a failure row
  --   pending reconciliation whose charge was applied, a debited batch's batch_usage rows, a
  --   settled hold's placeholders and a realtime session's summary row. Each is decided per row with index lookups
  --   (credit_ledger_source_ref_idx, the gateway_request_charges and reservation primary keys),
  --   with no assumption about when the row landed.
  -- * Active holds (held or reserved), in every period until they end: video and free-model
  --   holds less the cost already audited for them, other holds (batch, realtime) less what was
  --   captured or released. Realtime holds carry no key; their session does.
  -- * Captured video, free-model and background response holds made in the period, less the cost
  --   audited for them, so a capture counts before (or without) its request row and once after it lands.
  -- * Money movements (private.unbilled_spend), each at its time: stepped charges, one-off charges
  --   whose request row has not landed or is pending reconciliation, batch debits, and the
  --   uncollected part of delivered requests pending reconciliation.
  --
  -- Holds and request rows are matched by workspace and ids; their keys are compared null-safely
  -- because deleting a key sets both key_id columns to NULL (ON DELETE SET NULL).
  select request.key_id, request.created_at, false, request.cost_nanos
  from public.gateway_requests request
  where request.workspace_id = p_workspace_id
    and (p_key_ids is null or request.key_id = any (p_key_ids))
    and request.success is true
    and request.cost_nanos > 0
    and request.created_at >= coalesce(p_since, '-infinity'::timestamptz)
    and not (request.request_id = any (coalesce(p_exclude_request_ids, '{}'::text[])))
    -- A realtime session's summary row: its debits count, each at its time (private.unbilled_spend).
    and request.realtime_session_id is null
    and not (request.request_id like 'batch_hold_usage:%' and exists (
      select 1 from public.gateway_wallet_reservations hold
      where hold.workspace_id = request.workspace_id
        and hold.key_id is not distinct from request.key_id
        and hold.status in ('held', 'reserved')
        and starts_with(request.request_id, 'batch_hold_usage:' || hold.reservation_id || ':')
    ))
    -- Charged in steps, or pending reconciliation with an applied charge.
    and not (request.billing_request_id is not null and (
      exists (
        select 1 from public.credit_ledger movement
        where movement.source_ref_type = 'gateway_request'
          and movement.source_ref_id = request.billing_request_id
          and movement.workspace_id = request.workspace_id
          and movement.ref_type = 'gateway_request_charge')
      or ((request.expected_cost_nanos is not null
          or (request.created_at < (select private.pending_json_cutoff())
            and coalesce(request.detail_metadata -> 'accounting_finalization' ->> 'billing_status' = 'pending_reconciliation', false)))
        and exists (
          select 1 from public.gateway_request_charges charge
          where charge.workspace_id = request.workspace_id
            and charge.request_id = request.billing_request_id
            and charge.status = 'applied'))))
    -- A debited batch's rows.
    and not (starts_with(request.request_id, 'batch_usage:') and (
      exists (
        select 1 from public.gateway_request_charges capture
        where capture.workspace_id = request.workspace_id
          and capture.request_id = 'batch_capture:' || split_part(request.request_id, ':', 2)
          and capture.status = 'applied')
      or exists (
        select 1 from public.credit_ledger debit
        where debit.source_ref_type = 'async_job'
          and debit.source_ref_id = split_part(request.request_id, ':', 2)
          and debit.workspace_id = request.workspace_id
          and debit.ref_type = 'async_job_charge')))
    -- A debited video's audit row (its debit counts, at its time).
    and not (request.endpoint = 'video.generation' and exists (
        select 1 from public.credit_ledger debit
        where debit.ref_type = 'async_job_charge'
          and debit.ref_id = request.workspace_id::text || ':video_hold:' || request.request_id))
    -- A settled hold's placeholders (batch_hold_usage:<reservation>:<n>).
    and not (starts_with(request.request_id, 'batch_hold_usage:') and exists (
      select 1 from public.gateway_wallet_reservations hold
      where hold.workspace_id = request.workspace_id
        and hold.reservation_id = regexp_replace(substr(request.request_id, 18), ':[^:]*$', '')
        and hold.status not in ('held', 'reserved')))
  union all
  -- Charged requests that did not succeed (gateway_requests_charged_unsuccessful_cost_idx).
  select request.key_id, request.created_at, false, request.cost_nanos
  from public.gateway_requests request
  where request.workspace_id = p_workspace_id
    and (p_key_ids is null or request.key_id = any (p_key_ids))
    and request.success is not true
    and request.cost_nanos > 0
    and request.created_at >= coalesce(p_since, '-infinity'::timestamptz)
    and not (request.request_id = any (coalesce(p_exclude_request_ids, '{}'::text[])))
    and request.realtime_session_id is null
    -- A debited video's audit row.
    and not (request.endpoint = 'video.generation' and exists (
        select 1 from public.credit_ledger debit
        where debit.ref_type = 'async_job_charge'
          and debit.ref_id = request.workspace_id::text || ':video_hold:' || request.request_id))
    -- Charged in steps, or pending reconciliation with an applied charge.
    and not (request.billing_request_id is not null and (
      exists (
        select 1 from public.credit_ledger movement
        where movement.source_ref_type = 'gateway_request'
          and movement.source_ref_id = request.billing_request_id
          and movement.workspace_id = request.workspace_id
          and movement.ref_type = 'gateway_request_charge')
      or ((request.expected_cost_nanos is not null
          or (request.created_at < (select private.pending_json_cutoff())
            and coalesce(request.detail_metadata -> 'accounting_finalization' ->> 'billing_status' = 'pending_reconciliation', false)))
        and exists (
          select 1 from public.gateway_request_charges charge
          where charge.workspace_id = request.workspace_id
            and charge.request_id = request.billing_request_id
            and charge.status = 'applied'))))
  union all
  select coalesce(reservation.key_id, session.key_id), reservation.created_at,
    reservation.status in ('held', 'reserved'),
    case
      when reservation.reservation_id like 'video_hold:%' or reservation.reservation_id like 'free_model_hold:%'
        or reservation.reservation_id like 'response_hold:%' or reservation.reservation_id like '3d_hold:%' then
        greatest(0, (case when reservation.status = 'captured'
          then coalesce(reservation.settled_amount_nanos, reservation.amount_nanos)
          else reservation.amount_nanos end) - coalesce(audit.cost, 0))
      else greatest(0, reservation.amount_nanos - coalesce(reservation.captured_nanos, 0) - coalesce(reservation.released_nanos, 0))
    end
  from public.gateway_wallet_reservations reservation
  left join public.gateway_realtime_sessions session
    on reservation.key_id is null
    and session.workspace_id = reservation.workspace_id
    and session.session_id = reservation.hold_ref_id
  left join lateral (
    select sum(request.cost_nanos) as cost
    from public.gateway_requests request
    where (reservation.reservation_id like 'video_hold:%' or reservation.reservation_id like 'free_model_hold:%'
        or reservation.reservation_id like 'response_hold:%' or reservation.reservation_id like '3d_hold:%')
      and request.workspace_id = reservation.workspace_id
      and request.key_id is not distinct from reservation.key_id
      and request.request_id = reservation.hold_ref_id
      and coalesce(request.cost_nanos, 0) > 0
      and (reservation.reservation_id not like 'free_model_hold:%'
        or request.detail_metadata->>'free_model_fee_request_id' = substr(reservation.reservation_id, 17))
  ) audit on true
  where reservation.workspace_id = p_workspace_id
    and (p_key_ids is null or coalesce(reservation.key_id, session.key_id) = any (p_key_ids))
    and (reservation.status in ('held', 'reserved')
      or (reservation.status = 'captured'
        and (reservation.reservation_id like 'video_hold:%' or reservation.reservation_id like 'free_model_hold:%'
          or reservation.reservation_id like 'response_hold:%' or reservation.reservation_id like '3d_hold:%')
        and reservation.created_at >= coalesce(p_since, '-infinity'::timestamptz)
        -- A video hold whose debit is recorded counts through the debit (private.unbilled_spend).
        -- A response or 3D hold's debit is not a money movement there, so a captured response hold keeps
        -- counting its settled amount less its audited cost until the request row carries the cost.
        and (reservation.reservation_id like 'response_hold:%' or reservation.reservation_id like '3d_hold:%' or not exists (
          select 1 from public.credit_ledger debit
          where debit.ref_type = 'async_job_charge'
            and debit.ref_id = reservation.workspace_id::text || ':' || reservation.reservation_id))))
  union all
  select unbilled.key_id, unbilled.at, false, unbilled.nanos
  from private.unbilled_spend(p_workspace_id, p_since, p_key_ids, p_exclude_request_ids, p_exclude_charge_ids) unbilled;
$function$;

COMMENT ON FUNCTION "private"."budget_spend_items"(uuid, timestamp with time zone, uuid[], text[], text[]) IS 'Spend items counted toward workspace and department budgets: positive-cost requests except those whose money movements replace them, active holds in every period, captured video, 3D, free-model and background response holds less their audited cost (each hold''s batch_hold_usage rows counted once), and private.unbilled_spend (money movements, each at its time).';

REVOKE ALL ON FUNCTION "private"."budget_spend_items"(uuid, timestamp with time zone, uuid[], text[], text[]) FROM PUBLIC;

REVOKE ALL ON FUNCTION "private"."budget_spend_items"(uuid, timestamp with time zone, uuid[], text[], text[]) FROM "postgres";

GRANT EXECUTE ON FUNCTION "private"."budget_spend_items"(uuid, timestamp with time zone, uuid[], text[], text[]) TO "postgres";

CREATE OR REPLACE FUNCTION public.gateway_wallet_reserve_once_without_workspace_budget (
  p_workspace_id   uuid,
  p_reservation_id text,
  p_amount_nanos   bigint,
  p_hold_ref_id    text    DEFAULT NULL::text,
  p_key_id         uuid    DEFAULT NULL::uuid,
  p_request_count  integer DEFAULT NULL::integer
)
  RETURNS TABLE (
    ok                    boolean,
    applied               boolean,
    reason                text,
    amount_nanos          bigint,
    before_balance_nanos  bigint,
    after_balance_nanos   bigint,
    before_reserved_nanos bigint,
    after_reserved_nanos  bigint
  )
  LANGUAGE plpgsql
  SECURITY DEFINER
  SET search_path TO ''
  AS $function$
declare
  v_wallet public.wallets%rowtype;
  v_existing public.gateway_wallet_reservations%rowtype;
  v_key public.keys%rowtype;
  v_available bigint;
  v_before_balance bigint;
  v_before_reserved bigint;
  v_day_start timestamptz := (date_trunc('day', now() at time zone 'utc') at time zone 'utc');
  v_week_start timestamptz := (date_trunc('week', now() at time zone 'utc') at time zone 'utc');
  v_month_start timestamptz := (date_trunc('month', now() at time zone 'utc') at time zone 'utc');
  v_day_requests bigint := 0;
  v_week_requests bigint := 0;
  v_month_requests bigint := 0;
  v_day_cost bigint := 0;
  v_week_cost bigint := 0;
  v_month_cost bigint := 0;
  v_requested_count integer := greatest(0, coalesce(p_request_count, 0));
  v_video_exposure record;
begin
  if p_workspace_id is null or coalesce(trim(p_reservation_id), '') = '' then
    raise exception 'invalid_reservation_identity';
  end if;
  if p_amount_nanos is null or p_amount_nanos <= 0 then
    raise exception 'invalid_reservation_amount';
  end if;
  if p_key_id is not null and v_requested_count <= 0 then
    raise exception 'batch_request_count_required';
  end if;
  if v_requested_count > 10000 then
    raise exception 'batch_request_limit_exceeded';
  end if;

  select * into v_existing
  from public.gateway_wallet_reservations
  where workspace_id = p_workspace_id and reservation_id = p_reservation_id
  for update;
  if found then
    select * into v_wallet from public.wallets
    where workspace_id = p_workspace_id for update;
    if not found then
      return query select false, false, 'wallet_not_found'::text, p_amount_nanos,
        null::bigint, null::bigint, null::bigint, null::bigint;
      return;
    end if;
    if v_existing.amount_nanos <> p_amount_nanos
      or v_existing.key_id is distinct from p_key_id
      or coalesce(v_existing.request_count, 0) <> v_requested_count then
      raise exception 'reservation_identity_mismatch';
    end if;
    if v_existing.status in ('held', 'reserved') then
      return query select true, false, 'already_reserved'::text, v_existing.amount_nanos,
        coalesce(v_wallet.balance_nanos, 0), coalesce(v_wallet.balance_nanos, 0),
        coalesce(v_wallet.reserved_nanos, 0), coalesce(v_wallet.reserved_nanos, 0);
      return;
    end if;
    return query select false, false, 'reservation_not_active'::text, v_existing.amount_nanos,
      coalesce(v_wallet.balance_nanos, 0), coalesce(v_wallet.balance_nanos, 0),
      coalesce(v_wallet.reserved_nanos, 0), coalesce(v_wallet.reserved_nanos, 0);
    return;
  end if;

  if p_key_id is not null then
    select * into v_key from public.keys where id = p_key_id for update;
    if not found then
      return query select false, false, 'key_not_found'::text, p_amount_nanos,
        null::bigint, null::bigint, null::bigint, null::bigint;
      return;
    end if;
    if v_key.workspace_id <> p_workspace_id then
      return query select false, false, 'key_wrong_workspace'::text, p_amount_nanos,
        null::bigint, null::bigint, null::bigint, null::bigint;
      return;
    end if;
    if v_key.status <> 'active' or (v_key.expires_at is not null and v_key.expires_at <= now()) then
      return query select false, false, 'key_not_active'::text, p_amount_nanos,
        null::bigint, null::bigint, null::bigint, null::bigint;
      return;
    end if;
    if coalesce(v_key.soft_blocked, false) then
      return query select false, false, 'key_limit_soft_blocked'::text, p_amount_nanos,
        null::bigint, null::bigint, null::bigint, null::bigint;
      return;
    end if;

    -- The key's usage (private.key_spend_items): successful requests count as requests and cost,
    -- charged ones that did not succeed and money movements as cost only.
    select
      count(*) filter (where usage.served and usage.at >= v_day_start),
      count(*) filter (where usage.served and usage.at >= v_week_start),
      count(*) filter (where usage.served and usage.at >= v_month_start),
      coalesce(sum(usage.nanos) filter (where usage.at >= v_day_start), 0),
      coalesce(sum(usage.nanos) filter (where usage.at >= v_week_start), 0),
      coalesce(sum(usage.nanos) filter (where usage.at >= v_month_start), 0)
    into v_day_requests, v_week_requests, v_month_requests,
      v_day_cost, v_week_cost, v_month_cost
    from private.key_spend_items(p_workspace_id, least(v_day_start, v_week_start, v_month_start), array[p_key_id]) usage;

    -- Video, 3D and background response create audit rows have zero cost until completion. Count the unpaid
    -- portion of each reservation under the same key lock as admission. Captured
    -- reservations bridge the gap until the final request audit is persisted.
    -- Active holds remain exposure across budget-window boundaries.
    with exposure as (
      select r.created_at, r.status in ('held', 'reserved') as active,
        greatest(0, (case when r.status = 'captured'
          then coalesce(r.settled_amount_nanos, r.amount_nanos)
          else r.amount_nanos end) - coalesce(a.cost, 0)) as cost,
        case when coalesce(a.requests, 0) = 0 then 1 else 0 end as requests
      from public.gateway_wallet_reservations r
      left join lateral (
        select sum(gr.cost_nanos) as cost, count(*) as requests
        from public.gateway_requests gr
        where gr.workspace_id = r.workspace_id and gr.key_id = r.key_id
          and gr.request_id = r.hold_ref_id
          and (r.reservation_id not like 'free_model_hold:%' or
            gr.detail_metadata->>'free_model_fee_request_id' = substr(r.reservation_id, 17))
          and (gr.success is true or gr.cost_nanos > 0)
      ) a on true
      where r.workspace_id = p_workspace_id and r.key_id = p_key_id
        and (r.reservation_id like 'video_hold:%' or r.reservation_id like 'free_model_hold:%'
          or r.reservation_id like 'response_hold:%' or r.reservation_id like '3d_hold:%')
        and r.status in ('held', 'reserved', 'captured')
        and (r.status in ('held', 'reserved') or r.created_at >= least(v_day_start, v_week_start, v_month_start))
        -- A captured video whose debit is recorded counts through the debit, at its time
        -- (private.key_spend_items, above).
        and not (r.status = 'captured' and r.reservation_id not like '3d_hold:%' and exists (
          select 1 from public.credit_ledger debit
          where debit.ref_type = 'async_job_charge'
            and debit.ref_id = r.workspace_id::text || ':' || r.reservation_id))
    )
    select
      coalesce(sum(cost) filter (where active or created_at >= v_day_start), 0) as day_cost,
      coalesce(sum(cost) filter (where active or created_at >= v_week_start), 0) as week_cost,
      coalesce(sum(cost) filter (where active or created_at >= v_month_start), 0) as month_cost,
      coalesce(sum(requests) filter (where active or created_at >= v_day_start), 0) as day_requests,
      coalesce(sum(requests) filter (where active or created_at >= v_week_start), 0) as week_requests,
      coalesce(sum(requests) filter (where active or created_at >= v_month_start), 0) as month_requests
    into v_video_exposure from exposure;
    v_day_cost := v_day_cost + v_video_exposure.day_cost;
    v_week_cost := v_week_cost + v_video_exposure.week_cost;
    v_month_cost := v_month_cost + v_video_exposure.month_cost;
    v_day_requests := v_day_requests + v_video_exposure.day_requests;
    v_week_requests := v_week_requests + v_video_exposure.week_requests;
    v_month_requests := v_month_requests + v_video_exposure.month_requests;

    if coalesce(v_key.daily_limit_requests, 0) > 0
      and v_day_requests + v_requested_count > v_key.daily_limit_requests then
      return query select false, false, 'daily_request_limit_reached'::text, p_amount_nanos,
        null::bigint, null::bigint, null::bigint, null::bigint;
      return;
    end if;
    if coalesce(v_key.weekly_limit_requests, 0) > 0
      and v_week_requests + v_requested_count > v_key.weekly_limit_requests then
      return query select false, false, 'weekly_request_limit_reached'::text, p_amount_nanos,
        null::bigint, null::bigint, null::bigint, null::bigint;
      return;
    end if;
    if coalesce(v_key.monthly_limit_requests, 0) > 0
      and v_month_requests + v_requested_count > v_key.monthly_limit_requests then
      return query select false, false, 'monthly_request_limit_reached'::text, p_amount_nanos,
        null::bigint, null::bigint, null::bigint, null::bigint;
      return;
    end if;
    if coalesce(v_key.daily_limit_cost_nanos, 0) > 0
      and v_day_cost + p_amount_nanos > v_key.daily_limit_cost_nanos then
      return query select false, false, 'daily_cost_limit_reached'::text, p_amount_nanos,
        null::bigint, null::bigint, null::bigint, null::bigint;
      return;
    end if;
    if coalesce(v_key.weekly_limit_cost_nanos, 0) > 0
      and v_week_cost + p_amount_nanos > v_key.weekly_limit_cost_nanos then
      return query select false, false, 'weekly_cost_limit_reached'::text, p_amount_nanos,
        null::bigint, null::bigint, null::bigint, null::bigint;
      return;
    end if;
    if coalesce(v_key.monthly_limit_cost_nanos, 0) > 0
      and v_month_cost + p_amount_nanos > v_key.monthly_limit_cost_nanos then
      return query select false, false, 'monthly_cost_limit_reached'::text, p_amount_nanos,
        null::bigint, null::bigint, null::bigint, null::bigint;
      return;
    end if;
  end if;

  select * into v_wallet from public.wallets
  where workspace_id = p_workspace_id for update;
  if not found then
    return query select false, false, 'wallet_not_found'::text, p_amount_nanos,
      null::bigint, null::bigint, null::bigint, null::bigint;
    return;
  end if;
  v_available := coalesce(v_wallet.balance_nanos, 0) - coalesce(v_wallet.reserved_nanos, 0);
  if v_available < p_amount_nanos then
    return query select false, false, 'insufficient_balance'::text, p_amount_nanos,
      coalesce(v_wallet.balance_nanos, 0), coalesce(v_wallet.balance_nanos, 0),
      coalesce(v_wallet.reserved_nanos, 0), coalesce(v_wallet.reserved_nanos, 0);
    return;
  end if;

  insert into public.gateway_wallet_reservations (
    reservation_id, workspace_id, amount_nanos, status, hold_ref_id,
    key_id, request_count, created_at, updated_at
  ) values (
    p_reservation_id, p_workspace_id, p_amount_nanos, 'reserved',
    nullif(trim(coalesce(p_hold_ref_id, '')), ''), p_key_id,
    nullif(v_requested_count, 0), now(), now()
  );

  v_before_balance := coalesce(v_wallet.balance_nanos, 0);
  v_before_reserved := coalesce(v_wallet.reserved_nanos, 0);
  update public.wallets
  set reserved_nanos = v_before_reserved + p_amount_nanos, updated_at = now()
  where workspace_id = p_workspace_id
  returning * into v_wallet;

  if p_key_id is not null and p_reservation_id not like 'video_hold:%' and p_reservation_id not like 'free_model_hold:%'
    and p_reservation_id not like 'response_hold:%' and p_reservation_id not like '3d_hold:%' then
    insert into public.gateway_requests (
      workspace_id, request_id, endpoint, model_id, provider,
      status_code, success, usage, cost_nanos, currency, key_id
    )
    select
      p_workspace_id,
      'batch_hold_usage:' || p_reservation_id || ':' || item::text,
      'batch',
      'batch/reserved',
      null,
      202,
      true,
      jsonb_build_object('batch_reserved', true),
      (p_amount_nanos / v_requested_count)
        + case when item <= (p_amount_nanos % v_requested_count) then 1 else 0 end,
      'USD',
      p_key_id
    from generate_series(1, v_requested_count) as item
    ;
  end if;

  return query select true, true, null::text, p_amount_nanos,
    v_before_balance, coalesce(v_wallet.balance_nanos, 0),
    v_before_reserved, coalesce(v_wallet.reserved_nanos, 0);
end;
$function$;

GRANT EXECUTE ON FUNCTION "public"."gateway_wallet_reserve_once_without_workspace_budget"(uuid, text, bigint, text, uuid, integer) TO "service_role";

REVOKE ALL ON FUNCTION "public"."gateway_wallet_reserve_once_without_workspace_budget"(uuid, text, bigint, text, uuid, integer) FROM "postgres";

GRANT EXECUTE ON FUNCTION "public"."gateway_wallet_reserve_once_without_workspace_budget"(uuid, text, bigint, text, uuid, integer) TO "postgres";

REVOKE ALL ON FUNCTION "public"."gateway_wallet_reserve_once_without_workspace_budget"(uuid, text, bigint, text, uuid, integer) FROM PUBLIC, "anon", "authenticated";

CREATE OR REPLACE FUNCTION public.upsert_gateway_request_into_workspace_usage_rollup (
  p_request_row_id     uuid,
  p_request_created_at timestamp with time zone,
  p_workspace_id       uuid
)
  RETURNS boolean
  LANGUAGE plpgsql
  SECURITY DEFINER
  SET search_path TO ''
  AS $function$
declare
  v_fact record;
  v_seconds numeric;
  v_3d_meters constant text[] := array['text_to_3d','image_to_3d','additional_views','pbr_materials'];
begin
  select fact.request_event_id, fact.occurred_at, request.endpoint, request.usage, request.cost_nanos, request.pricing_lines
  into v_fact
  from public.gateway_requests request
  join public.v2_request_facts fact
    on fact.gateway_request_id = request.id
    and fact.gateway_request_created_at = request.created_at
    and fact.workspace_id = request.workspace_id
  where request.id = p_request_row_id
    and request.created_at = p_request_created_at
    and request.workspace_id = p_workspace_id
  for update of fact;

  if not found then return false; end if;

  if v_fact.endpoint = '3d.generate' then
    -- The queued event starts at zero. Replace the final measurements under
    -- the fact lock so a retried settlement never adds another charge.
    update public.v2_request_facts
    set cost_nanos = v_fact.cost_nanos
    where request_event_id = v_fact.request_event_id;

    delete from public.v2_request_pricing_lines
    where request_event_id = v_fact.request_event_id and meter_key = any(v_3d_meters);
    insert into public.v2_request_pricing_lines (
      request_event_id, sku_id, sku_meter_id, meter_key, quantity, unit, unit_price_nanos, charged_nanos
    )
    select v_fact.request_event_id, meter.sku_id, meter.sku_meter_id, line->>'dimension',
      (line->>'quantity')::numeric, 'unit', (line->>'unit_price_usd')::numeric * 1000000000,
      (line->>'line_nanos')::bigint
    from jsonb_array_elements(v_fact.pricing_lines) as line
    left join public.v2_pricing_sku_meters meter
      on meter.sku_meter_id::text = line->>'rule_id' and meter.meter_key = line->>'dimension'
    where line->>'dimension' = any(v_3d_meters);

    delete from public.v2_request_usage
    where request_event_id = v_fact.request_event_id and meter_key = any(v_3d_meters);
    insert into public.v2_request_usage (
      request_event_id, sku_meter_id, meter_key, modality, unit, quantity, source, billable, sequence
    )
    select v_fact.request_event_id, case when count(*) = 1 then (array_agg(pricing.sku_meter_id))[1] end, pricing.meter_key,
      '3d', 'unit', (v_fact.usage->>pricing.meter_key)::numeric, 'gateway', true, 0
    from public.v2_request_pricing_lines pricing
    where pricing.request_event_id = v_fact.request_event_id and pricing.meter_key = any(v_3d_meters)
    group by pricing.meter_key;
  end if;

  if v_fact.endpoint = 'video.generation'
    and v_fact.usage->>'output_video_seconds' ~ '^[0-9]+(\.[0-9]+)?$' then
    v_seconds := (v_fact.usage->>'output_video_seconds')::numeric;
    if v_seconds > 0 then
      -- Replace the measurement, never increment it: polling and webhooks can
      -- deliver the same completed job repeatedly, with different old sequences.
      delete from public.v2_request_usage
      where request_event_id = v_fact.request_event_id
        and meter_key in ('output_video_seconds', 'video_seconds');
      insert into public.v2_request_usage (
        request_event_id, meter_key, modality, unit, quantity, source, billable, sequence
      ) values (
        v_fact.request_event_id, 'output_video_seconds', 'video', 'seconds',
        v_seconds, 'gateway', true, 0
      );
    end if;
  end if;

  insert into public.v2_analytics_outbox (
    request_event_id, workspace_id, occurred_at, status, attempt_count,
    available_at, last_error, updated_at
  ) values (
    v_fact.request_event_id, p_workspace_id, v_fact.occurred_at, 'pending', 0,
    now(), null, now()
  ) on conflict (request_event_id) do update set
    status = 'pending', attempt_count = 0, available_at = now(),
    last_error = null, updated_at = now();
  return true;
end;
$function$;

GRANT EXECUTE ON FUNCTION "public"."upsert_gateway_request_into_workspace_usage_rollup"(uuid, timestamp WITH time zone, uuid) TO "service_role";

REVOKE ALL ON FUNCTION "public"."upsert_gateway_request_into_workspace_usage_rollup"(uuid, timestamp WITH time zone, uuid) FROM "postgres";

GRANT EXECUTE ON FUNCTION "public"."upsert_gateway_request_into_workspace_usage_rollup"(uuid, timestamp WITH time zone, uuid) TO "postgres";

REVOKE ALL ON FUNCTION "public"."upsert_gateway_request_into_workspace_usage_rollup"(uuid, timestamp WITH time zone, uuid) FROM PUBLIC, "anon", "authenticated";
