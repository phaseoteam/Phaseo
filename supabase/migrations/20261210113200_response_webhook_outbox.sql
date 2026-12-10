-- Customer webhooks for background Responses (POST /v1/responses with background: true).
-- The async webhook outbox trigger now enqueues events for kind 'response' jobs that were
-- submitted with a webhook, like video and batch jobs:
--   response.status_changed (every status change),
--   response.completed (status completed or incomplete),
--   response.failed, response.cancelled.
-- A response has no created, progress or expired event. gateway_async_webhook_deliveries.kind
-- has no CHECK constraint, and the claim/record functions take any kind, so only the trigger
-- function changes.

create or replace function public.gateway_async_operation_video_webhook_outbox()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_previous text;
  v_current text := lower(coalesce(new.status, ''));
  v_terminal_phase text;
begin
  if new.kind not in ('video', 'batch', 'response')
     or new.meta->'webhook' is null
     or new.meta->'webhook' = 'null'::jsonb then
    return new;
  end if;

  if tg_op = 'INSERT' and new.kind <> 'response' then
    perform public.enqueue_gateway_async_webhook_delivery(
      new.workspace_id, new.kind, new.internal_id,
      new.kind || '.created', new.kind || '.created', 'created', null, null, v_current
    );
  end if;

  v_previous := case when tg_op = 'INSERT' then '' else lower(coalesce(old.status, '')) end;
  if v_previous = v_current then return new; end if;

  if tg_op = 'UPDATE' then
  perform public.enqueue_gateway_async_webhook_delivery(
    new.workspace_id, new.kind, new.internal_id,
    new.kind || '.status_changed:' || coalesce(nullif(v_previous, ''), 'unknown') || ':' || coalesce(nullif(v_current, ''), 'unknown'),
    new.kind || '.status_changed', 'status_changed', null,
    nullif(v_previous, ''), nullif(v_current, '')
  );
  end if;

  if new.kind = 'response' then
    v_terminal_phase := case v_current
      when 'completed' then 'completed'
      when 'incomplete' then 'completed'
      when 'failed' then 'failed'
      when 'cancelled' then 'cancelled'
      when 'canceled' then 'cancelled'
      else null
    end;
  else
    v_terminal_phase := case v_current
      when 'completed' then 'completed'
      when 'failed' then 'failed'
      when 'cancelled' then 'cancelled'
      when 'canceled' then 'cancelled'
      when 'expired' then 'expired'
      else null
    end;
  end if;
  if v_terminal_phase is not null then
    perform public.enqueue_gateway_async_webhook_delivery(
      new.workspace_id, new.kind, new.internal_id,
      new.kind || '.' || v_terminal_phase,
      new.kind || '.' || v_terminal_phase,
      v_terminal_phase,
      null,
      nullif(v_previous, ''),
      nullif(v_current, '')
    );
  end if;
  return new;
end;
$$;

revoke all on function public.gateway_async_operation_video_webhook_outbox()
  from public, anon, authenticated;
