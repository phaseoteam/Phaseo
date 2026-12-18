CREATE OR REPLACE FUNCTION private.mobile_push_group_message (
  p_group_key text,
  p_items     jsonb
)
  RETURNS jsonb
  LANGUAGE plpgsql
  IMMUTABLE
  SET search_path TO ''
  AS $function$
-- Writes the push for one group. p_items lists every event in it, oldest first, with prior same-day
-- events included only for price and provider groups.
-- Items carry kind, modelSlug, labSlug, providerSlug, modelName,
-- labName, providerName, title, body and href. Returns kind, modelSlug, title, body, href and
-- count (models for release and provider groups, changes for price groups).
--   one        the event as written.
--   2 or 3     every model named: "OpenAI released GPT-6 Astra and GPT-6 Astra Pro".
--   4 or more  counted, the first three named in the body, and the lab or provider page opened:
--              "DeepSeek released 12 models", "DeepSeek V5, V5 Lite, V5 Coder and 9 more".
-- Names after the first drop a leading lab name when the model is from the first model's lab.
declare
  v_size integer := coalesce(jsonb_array_length(p_items), 0);
  v_first jsonb := p_items -> 0;
  v_last jsonb := p_items -> (coalesce(jsonb_array_length(p_items), 0) - 1);
  v_scope text := split_part(coalesce(p_group_key, ''), ':', 1);
  v_names text[];
  v_count integer;
  v_joined text;
  v_released boolean;
  v_on_phaseo boolean;
  v_owner text;
begin
  if v_size = 0 then
    return null;
  end if;

  if v_size > 1 and v_scope = 'price' then
    return jsonb_build_object(
      'kind', 'price_changed',
      'modelSlug', v_last ->> 'modelSlug',
      'title', left(coalesce(v_last ->> 'modelName', v_last ->> 'modelSlug') || ' prices changed', 300),
      'body', left(rtrim(v_last ->> 'title', '.') || coalesce(' at ' || (v_last ->> 'providerName'), '') || '. '
        || (v_size - 1) || case when v_size = 2 then ' other change today.' else ' other changes today.' end, 1000),
      'href', v_last ->> 'href',
      'count', v_size);
  end if;

  if v_size > 1 and v_scope in ('release', 'provider') then
    -- Each model once, in the order it first appeared.
    select array_agg(n.name order by n.ord), count(*)::integer
      into v_names, v_count
    from (
      select distinct on (coalesce(i.item ->> 'modelSlug', i.item ->> 'modelName'))
        i.ord,
        case
          when i.ord > 1 and (i.item ->> 'labSlug') = (v_first ->> 'labSlug') and nullif(i.item ->> 'labName', '') is not null
            and char_length(i.item ->> 'modelName') > char_length(i.item ->> 'labName') + 1
            and left(i.item ->> 'modelName', char_length(i.item ->> 'labName') + 1) = (i.item ->> 'labName') || ' '
            then substr(i.item ->> 'modelName', char_length(i.item ->> 'labName') + 2)
          else coalesce(i.item ->> 'modelName', i.item ->> 'modelSlug')
        end as name
      from jsonb_array_elements(p_items) with ordinality as i(item, ord)
      order by coalesce(i.item ->> 'modelSlug', i.item ->> 'modelName'), i.ord
    ) n;

    if v_count > 1 then
      v_joined := case
        when v_count <= 3 then array_to_string(v_names[1:v_count - 1], ', ') || ' and ' || v_names[v_count]
        else array_to_string(v_names[1:3], ', ') || ' and ' || (v_count - 3) || ' more'
      end;

      if v_scope = 'release' then
        v_owner := coalesce(nullif(v_first ->> 'labName', ''), v_first ->> 'labSlug');
        select bool_or(i ->> 'kind' = 'model_released'),
               bool_and(i ->> 'kind' = 'gateway_available' or i ->> 'body' = 'You can use it on Phaseo now.')
          into v_released, v_on_phaseo
        from jsonb_array_elements(p_items) as i;
        return jsonb_build_object(
          'kind', case when v_released then 'model_released' else 'gateway_available' end,
          'modelSlug', null,
          'title', left(case
            when v_released and v_count <= 3 then v_owner || ' released ' || v_joined
            when v_released then v_owner || ' released ' || v_count || ' models'
            when v_count <= 3 then v_joined || ' are now on Phaseo'
            else v_count || ' ' || v_owner || ' models are now on Phaseo'
          end, 300),
          'body', left(case
            when v_count > 3 then v_joined
            when not v_released then 'You can now use them through Phaseo.'
            when v_on_phaseo then 'You can use them on Phaseo now.'
            else 'See the details on Phaseo.'
          end, 1000),
          'href', '/organisations/' || (v_first ->> 'labSlug'),
          'count', v_count);
      end if;

      v_owner := coalesce(nullif(v_first ->> 'providerName', ''), v_first ->> 'providerSlug');
      return jsonb_build_object(
        'kind', 'provider_added',
        'modelSlug', null,
        'title', left(case
          when v_count <= 3 then v_joined || ' are now available from ' || v_owner
          else v_count || ' models are now available from ' || v_owner
        end, 300),
        'body', left(case when v_count <= 3 then v_owner || ' is now a provider for them on Phaseo.' else v_joined end, 1000),
        'href', '/api-providers/' || (v_first ->> 'providerSlug'),
        'count', v_count);
    end if;
  end if;

  -- One event, or one model told about twice: the newest event as written.
  return jsonb_build_object('kind', v_last ->> 'kind', 'modelSlug', v_last ->> 'modelSlug', 'title', v_last ->> 'title',
    'body', v_last ->> 'body', 'href', v_last ->> 'href', 'count', 1);
end;
$function$;

REVOKE ALL ON FUNCTION "private"."mobile_push_group_message"(text, jsonb) FROM PUBLIC;

REVOKE ALL ON FUNCTION "private"."mobile_push_group_message"(text, jsonb) FROM "postgres";

GRANT EXECUTE ON FUNCTION "private"."mobile_push_group_message"(text, jsonb) TO "postgres";

CREATE OR REPLACE FUNCTION public.claim_mobile_push_deliveries (
  p_limit       integer,
  p_claim_token uuid
)
  RETURNS TABLE (
    id              uuid,
    attempts        integer,
    expo_push_token text,
    channel_scheme  smallint,
    kind            text,
    category        text,
    model_slug      text,
    title           text,
    body            text,
    href            text,
    group_key       text,
    group_count     integer,
    tag             text,
    deliveries      integer,
    workspace_id    uuid,
    workspace_name  text
  )
  LANGUAGE plpgsql
  SECURITY DEFINER
  SET search_path TO ''
  AS $function$
-- Claims up to p_limit due pushes under the caller's token, skipping rows another run holds.
-- A device's rows that share a group key go out as one push, once at least one is due and none
-- is still settling (due within the next five minutes), or once the oldest has been due for ten
-- minutes; rows waiting for quiet hours to end, or for a later retry, stay behind. Release alerts count only this
-- batch. Price and provider alerts also count earlier sends since midnight UTC. The daily
-- group tag still replaces the earlier notification. Each push is returned under
-- its oldest row's id; the other rows point at it through merged_into. Workspace alerts carry
-- their own message and workspace, have no group key, and so always go alone.
-- Before claiming, rows over two days old, for a device that is no longer active, for a user who
-- has since switched push or the push's category off, or for a workspace the user has left are
-- closed instead of sent, and rows a crashed run left processing for ten minutes go back to the
-- queue to be grouped again.
-- Claims run one at a time: a call that finds another claim in progress returns nothing, and
-- the next run picks the work up. Otherwise two overlapping calls could each lock part of the
-- same group and send it as two pushes. The lock ends with the transaction; claimed rows are
-- processing by then, so a later claim cannot take them.
-- Weekly digest rows (digest_id) are never read here, so a backlog of them cannot use up
-- p_limit; claim_mobile_push_digests claims, closes and requeues them.
#variable_conflict use_column
declare
  v_day_start timestamp with time zone := date_trunc('day', now() at time zone 'UTC') at time zone 'UTC';
begin
  if p_limit is null or p_limit < 1 or p_limit > 500 then
    raise exception 'invalid_mobile_push_claim_limit';
  end if;
  if p_claim_token is null then
    raise exception 'invalid_mobile_push_claim_token';
  end if;
  if not pg_catalog.pg_try_advisory_xact_lock(pg_catalog.hashtextextended('claim_mobile_push_deliveries', 0)) then
    return;
  end if;

  update public.mobile_push_deliveries x
  set status = case when x.created_at <= now() - interval '2 days' then 'failed' else 'suppressed' end,
      error_code = case
        when x.created_at <= now() - interval '2 days' then 'expired'
        when dev.status <> 'active' then 'device_inactive'
        when not coalesce(p.enabled, false) then 'notifications_disabled'
        when x.workspace_id is not null and not exists (
          select 1 from public.workspace_members m where m.workspace_id = x.workspace_id and m.user_id = x.user_id
        ) then 'not_a_member'
        else 'category_disabled'
      end,
      merged_into = null,
      claim_token = null,
      claimed_at = null,
      updated_at = now()
  from public.mobile_push_devices dev
  left join public.mobile_notification_preferences p on p.user_id = dev.user_id
  where dev.id = x.device_id
    and x.digest_id is null
    and (x.status in ('pending', 'deferred') or (x.status = 'processing' and x.claimed_at < now() - interval '10 minutes'))
    and (
      x.created_at <= now() - interval '2 days' or dev.status <> 'active' or not coalesce(p.enabled, false)
      or (p.categories -> coalesce(x.message ->> 'category',
        (select private.mobile_push_category(e.kind) from public.catalogue_notification_events e where e.id = x.event_id))) = 'false'::jsonb
      or (x.workspace_id is not null and not exists (
        select 1 from public.workspace_members m where m.workspace_id = x.workspace_id and m.user_id = x.user_id
      ))
    );

  update public.mobile_push_deliveries x
  set status = 'pending', merged_into = null, claim_token = null, claimed_at = null, updated_at = now()
  where x.status = 'processing' and x.claimed_at < now() - interval '10 minutes' and x.digest_id is null;

  return query
  with due as (
    select w.device_id, coalesce(w.group_key, w.id::text) as unit
    from public.mobile_push_deliveries w
    where w.status in ('pending', 'deferred') and w.digest_id is null
    group by w.device_id, coalesce(w.group_key, w.id::text)
    having min(w.not_before) <= now()
      and (
        not bool_or(w.not_before > now() and w.not_before <= now() + interval '5 minutes')
        or min(w.not_before) <= now() - interval '10 minutes'
      )
    order by min(w.not_before), min(w.created_at)
    limit p_limit
  ),
  locked as (
    select x.id, x.device_id, x.group_key, x.event_id, x.created_at, x.attempts, x.message, x.workspace_id, d.unit
    from public.mobile_push_deliveries x
    join due d on d.device_id = x.device_id and d.unit = coalesce(x.group_key, x.id::text)
    where x.status in ('pending', 'deferred') and x.not_before <= now() and x.digest_id is null
    for update of x skip locked
  ),
  members as (
    select
      l.*,
      coalesce(e.occurred_at, l.created_at) as occurred_at,
      first_value(l.id) over (partition by l.device_id, l.unit order by l.created_at, l.id) as lead_id,
      count(*) over (partition by l.device_id, l.unit) as member_count,
      max(l.attempts) over (partition by l.device_id, l.unit) as max_attempts,
      case when e.id is null then l.message else jsonb_build_object(
        'kind', e.kind, 'modelSlug', e.model_slug, 'labSlug', e.lab_slug, 'providerSlug', e.provider_slug,
        'modelName', coalesce(nullif(btrim(e.payload ->> 'modelName'), ''), e.model_slug),
        'labName', coalesce(nullif(btrim(e.payload ->> 'labName'), ''), e.lab_slug),
        'providerName', coalesce(nullif(btrim(e.payload ->> 'providerName'), ''), e.provider_slug),
        'title', e.title, 'body', e.body, 'href', e.href
      ) end as item
    from locked l
    left join public.catalogue_notification_events e on e.id = l.event_id
  ),
  sent_today as (
    select g.device_id, g.unit, e.occurred_at, x.created_at, x.id,
      jsonb_build_object(
        'kind', e.kind, 'modelSlug', e.model_slug, 'labSlug', e.lab_slug, 'providerSlug', e.provider_slug,
        'modelName', coalesce(nullif(btrim(e.payload ->> 'modelName'), ''), e.model_slug),
        'labName', coalesce(nullif(btrim(e.payload ->> 'labName'), ''), e.lab_slug),
        'providerName', coalesce(nullif(btrim(e.payload ->> 'providerName'), ''), e.provider_slug),
        'title', e.title, 'body', e.body, 'href', e.href
      ) as item
    from (select distinct m.device_id, m.unit, m.group_key from members m where m.group_key is not null
          and m.group_key not like 'release:%') g
    join public.mobile_push_deliveries x
      on x.device_id = g.device_id and x.group_key = g.group_key and x.status = 'sent'
      and x.sent_at >= v_day_start and x.created_at > now() - interval '2 days'
    join public.catalogue_notification_events e on e.id = x.event_id
  ),
  composed as (
    -- What the device was already shown comes first, then what is new, each oldest first.
    select
      i.device_id,
      i.unit,
      private.mobile_push_group_message(max(i.group_key), jsonb_agg(i.item order by i.is_new, i.occurred_at, i.created_at, i.id)) as message
    from (
      select m.device_id, m.unit, m.group_key, true as is_new, m.occurred_at, m.created_at, m.id, m.item from members m
      union all
      select s.device_id, s.unit, s.unit, false, s.occurred_at, s.created_at, s.id, s.item from sent_today s
    ) i
    group by i.device_id, i.unit
  ),
  claimed as (
    update public.mobile_push_deliveries x
    set status = 'processing',
        claim_token = p_claim_token,
        claimed_at = now(),
        attempts = x.attempts + 1,
        merged_into = nullif(m.lead_id, x.id),
        updated_at = now()
    from members m
    where x.id = m.id
    returning x.id
  )
  select
    m.id,
    (m.max_attempts + 1)::integer,
    dev.expo_push_token,
    dev.channel_scheme,
    c.message ->> 'kind',
    coalesce(m.item ->> 'category', private.mobile_push_category(c.message ->> 'kind')),
    c.message ->> 'modelSlug',
    c.message ->> 'title',
    c.message ->> 'body',
    c.message ->> 'href',
    m.group_key,
    case when m.group_key is not null then (c.message ->> 'count')::integer end,
    case when m.group_key is not null then m.group_key || ':' || to_char(now() at time zone 'UTC', 'YYYY-MM-DD') end,
    m.member_count::integer,
    m.workspace_id,
    ws.name
  from members m
  join composed c on c.device_id = m.device_id and c.unit = m.unit
  join public.mobile_push_devices dev on dev.id = m.device_id
  left join public.workspaces ws on ws.id = m.workspace_id
  where m.id = m.lead_id
  order by m.id;
end;
$function$;

GRANT EXECUTE ON FUNCTION "public"."claim_mobile_push_deliveries"(integer, uuid) TO "service_role";

REVOKE ALL ON FUNCTION "public"."claim_mobile_push_deliveries"(integer, uuid) FROM "postgres";

GRANT EXECUTE ON FUNCTION "public"."claim_mobile_push_deliveries"(integer, uuid) TO "postgres";

REVOKE ALL ON FUNCTION "public"."claim_mobile_push_deliveries"(integer, uuid) FROM PUBLIC, "anon", "authenticated";
