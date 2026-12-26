-- Replace the old arity to avoid ambiguous PostgREST overloads.
DROP FUNCTION IF EXISTS public.stripe_apply_refund_once(uuid, text, text, bigint, text);

CREATE OR REPLACE FUNCTION public.stripe_apply_refund_once (
  p_workspace_id      uuid,
  p_payment_intent_id text,
  p_refund_id         text,
  p_refund_net_nanos  bigint,
  p_status            text,
  p_claim_ref_id      text DEFAULT ''::text
)
  RETURNS TABLE (
    applied              boolean,
    wallet_debited       boolean,
    before_balance_nanos bigint,
    after_balance_nanos  bigint,
    status               text
  )
  LANGUAGE plpgsql
  SECURITY DEFINER
  SET search_path TO 'public'
  AS $function$
-- Applies a Stripe refund to the wallet exactly once, keyed on the refund id.
-- Only the exact open claim may fund a refund or be released without a refund.
-- Explicit NULL means a refund without claim metadata. Older workers omit
-- the argument entirely, even when settling a self-service claim.
declare
    v_status text;
    v_purchase public.credit_ledger%rowtype;
    v_row public.credit_ledger%rowtype;
    v_found boolean := false;
    v_debited boolean;
    v_amount bigint;
    v_delta bigint;
    v_before bigint;
    v_after bigint;
    v_applied boolean := false;
begin
    if p_workspace_id is null then
        raise exception 'missing_workspace_id';
    end if;
    if coalesce(trim(p_payment_intent_id), '') = '' then
        raise exception 'missing_payment_intent_id';
    end if;

    v_status := case lower(trim(coalesce(p_status, '')))
        when 'succeeded' then 'Succeeded'
        when 'failed' then 'Failed'
        when 'canceled' then 'Canceled'
        when 'cancelled' then 'Canceled'
        else 'Pending'
    end;

    -- Same first lock as stripe_claim_self_serve_refund.
    select *
    into v_purchase
    from public.credit_ledger
    where ref_type = 'Stripe_Payment_Intent'
      and ref_id = p_payment_intent_id
    for update;

    if found and v_purchase.workspace_id <> p_workspace_id then
        raise exception 'payment_intent_workspace_mismatch';
    end if;

    if p_refund_id is not null then
        if trim(p_refund_id) = '' or starts_with(p_refund_id, 'self_serve_claim:') then
            raise exception 'invalid_refund_id';
        end if;
        select *
        into v_row
        from public.credit_ledger
        where ref_type = 'Stripe_Refund'
          and ref_id = p_refund_id
        for update;
        v_found := found;
        if v_found and v_row.workspace_id <> p_workspace_id then
            raise exception 'refund_workspace_mismatch';
        end if;
        if v_found and v_row.source_ref_id is not null and v_row.source_ref_id <> p_payment_intent_id then
            raise exception 'refund_payment_mismatch';
        end if;
    end if;

    if not v_found then
        -- During a rolling deploy, retry an unidentified event after the new
        -- webhook handler can supply the claim ID. Never debit a second time.
        if p_claim_ref_id = '' and v_purchase.refund_claim_state = 'Applying' then
            raise exception 'refund_claim_identity_required';
        end if;

        select cl.*
        into v_row
        from public.credit_ledger cl
        where cl.ref_type = 'Stripe_Refund'
          and cl.workspace_id = p_workspace_id
          and cl.source_ref_type = 'Stripe_Payment_Intent'
          and cl.source_ref_id = p_payment_intent_id
          and cl.ref_id = p_claim_ref_id
          and starts_with(cl.ref_id, 'self_serve_claim:' || p_payment_intent_id || ':')
          and cl.status = 'Applying'
        for update;
        v_found := found;

        if v_found and p_refund_id is not null then
            update public.credit_ledger
            set ref_id = p_refund_id
            where id = v_row.id;
            v_row.ref_id := p_refund_id;
        elsif v_found then
            -- No Stripe refund was created for this claim.
            if v_status not in ('Failed', 'Canceled') then
                v_status := 'Canceled';
            end if;
        elsif p_refund_id is null then
            return query select false, false, null::bigint, null::bigint, 'claim_not_found'::text;
            return;
        else
            if p_refund_net_nanos is null or p_refund_net_nanos <= 0 then
                raise exception 'invalid_refund_amount';
            end if;
            select w.balance_nanos into v_before from public.wallets w where w.workspace_id = p_workspace_id;
            insert into public.credit_ledger (
                workspace_id, event_time, kind, amount_nanos, before_balance_nanos, after_balance_nanos,
                ref_type, ref_id, status, source_ref_type, source_ref_id, wallet_debited
            ) values (
                p_workspace_id, now(), 'refund', -p_refund_net_nanos, coalesce(v_before, 0), coalesce(v_before, 0),
                'Stripe_Refund', p_refund_id, v_status, 'Stripe_Payment_Intent', p_payment_intent_id, false
            )
            returning * into v_row;
        end if;
    end if;

    -- A late refund.created (pending) doesn't reopen a settled refund.
    if v_status = 'Pending' and v_row.status in ('Succeeded', 'Failed', 'Canceled') then
        v_status := v_row.status;
    end if;
    -- Failed and canceled are final for a refund id: a stale succeeded (or
    -- pending) event delivered after the failure must not debit again.
    if v_row.status in ('Failed', 'Canceled') then
        v_status := v_row.status;
    end if;

    -- Rows written before wallet_debited existed count as debited when the
    -- old code recorded a balance change on a succeeded refund.
    v_debited := coalesce(
        v_row.wallet_debited,
        lower(coalesce(v_row.status, '')) = 'succeeded' and v_row.before_balance_nanos <> v_row.after_balance_nanos
    );

    -- Reconcile the held amount with Stripe's actual credit share. Failure
    -- releases the entire outstanding debit, including on the first event.
    v_amount := abs(v_row.amount_nanos);
    v_delta := case when v_debited then v_amount else 0 end;
    if v_row.status = 'Applying' and p_refund_id is not null
       and v_status not in ('Failed', 'Canceled') and coalesce(p_refund_net_nanos, 0) <= 0 then
        raise exception 'invalid_refund_amount';
    end if;
    if (v_row.status = 'Applying' or not v_debited) and p_refund_net_nanos > 0 then
        v_amount := p_refund_net_nanos;
    end if;
    v_debited := v_status = 'Succeeded' or (v_status = 'Pending' and v_debited);
    v_delta := v_delta - case when v_debited then v_amount else 0 end;
    v_before := v_row.before_balance_nanos;
    v_after := v_row.after_balance_nanos;

    if v_delta <> 0 then
        update public.wallets w
        set balance_nanos = w.balance_nanos + v_delta,
            updated_at = now()
        where w.workspace_id = p_workspace_id
        returning w.balance_nanos - v_delta, w.balance_nanos
        into v_before, v_after;
        if not found then
            raise exception 'wallet_not_found';
        end if;
        v_applied := true;
    end if;

    update public.credit_ledger
    set status = v_status,
        amount_nanos = -v_amount,
        before_balance_nanos = v_before,
        after_balance_nanos = v_after,
        wallet_debited = v_debited,
        event_time = now()
    where id = v_row.id;

    -- An event for an older refund doesn't change the state of a newer open
    -- claim on the same payment (its own events and the 15-minute recovery
    -- rely on that state).
    if v_purchase.id is not null and (
           v_purchase.refund_claim_state in ('Applying', 'Requested')
           or (v_purchase.refund_claim_state = 'Succeeded' and v_row.status = 'Succeeded'
               and v_status in ('Failed', 'Canceled'))
       )
       and (v_row.status = 'Applying' or not exists (
           select 1
           from public.credit_ledger other
           where other.ref_type = 'Stripe_Refund'
             and other.workspace_id = p_workspace_id
             and other.source_ref_type = 'Stripe_Payment_Intent'
             and other.source_ref_id = p_payment_intent_id
             and other.status in ('Applying', 'Pending')
             and other.id <> v_row.id
       )) then
        update public.credit_ledger
        set refund_claim_state = case v_status when 'Pending' then 'Requested' else v_status end
        where id = v_purchase.id;
    end if;

    return query select v_applied, v_debited, v_before, v_after, v_status;
end;
$function$;

GRANT EXECUTE ON FUNCTION "public"."stripe_apply_refund_once"(uuid, text, text, bigint, text, text) TO "service_role";

REVOKE ALL ON FUNCTION "public"."stripe_apply_refund_once"(uuid, text, text, bigint, text, text) FROM "postgres";

GRANT EXECUTE ON FUNCTION "public"."stripe_apply_refund_once"(uuid, text, text, bigint, text, text) TO "postgres";

REVOKE ALL ON FUNCTION "public"."stripe_apply_refund_once"(uuid, text, text, bigint, text, text) FROM PUBLIC, "anon", "authenticated";
