-- Background Responses (OpenAI `background: true`) are async operations too: the gateway
-- records each queued response so GET /v1/responses/{id} can find it, and bills it when it
-- finishes.

alter table public.gateway_async_operations
  drop constraint if exists gateway_async_operations_kind_check;

alter table public.gateway_async_operations
  add constraint gateway_async_operations_kind_check
  check (kind = any (array['video'::text, 'batch'::text, 'music'::text, 'response'::text]));

comment on table public.gateway_async_operations is
  'Team-scoped registry for long-running operations (video, batch, music, background responses) with ownership and billing markers.';
