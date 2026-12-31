-- Let the planner push visibility and column selection below the pricing join.
CREATE VIEW private.monitor_catalogue WITH (security_invoker=true) AS
  with active_pricing_rules as (
    select
      pr.model_key,
      coalesce(nullif(lower(pr.pricing_plan), ''), 'standard') as pricing_plan,
      case
        when lower(coalesce(pr.meter, '')) like '%token%'
          or lower(coalesce(pr.unit, '')) in ('token', 'tokens')
          then pr.price_per_unit * (1000000 / nullif(pr.unit_size, 0))
        when lower(coalesce(pr.unit, '')) in ('minute', 'minutes', 'min', 'mins', 'm')
          then pr.price_per_unit / nullif(pr.unit_size, 0) / 60
        when lower(coalesce(pr.unit, '')) in ('hour', 'hours', 'hr', 'hrs', 'h')
          then pr.price_per_unit / nullif(pr.unit_size, 0) / 3600
        else pr.price_per_unit / nullif(pr.unit_size, 0)
      end as display_price,
      case
        when lower(coalesce(pr.meter, '')) like '%token%'
          or lower(coalesce(pr.unit, '')) in ('token', 'tokens')
          then '1M tokens'
        when lower(coalesce(pr.unit, '')) in ('minute', 'minutes', 'min', 'mins', 'm')
          then 'second'
        when lower(coalesce(pr.unit, '')) in ('hour', 'hours', 'hr', 'hrs', 'h')
          then 'second'
        when lower(coalesce(pr.unit, '')) in ('second', 'seconds', 'sec', 'secs', 's')
          then 'second'
        when lower(coalesce(pr.unit, '')) in ('image', 'images')
          then 'image'
        when lower(coalesce(pr.unit, '')) in ('video', 'videos')
          then 'video'
        when lower(coalesce(pr.unit, '')) in ('character', 'characters', 'char', 'chars')
          then 'character'
        else nullif(lower(coalesce(pr.unit, '')), '')
      end as display_unit,
      case
        when lower(coalesce(pr.meter, '')) in ('input_text_tokens', 'input_tokens') then 'input'
        when lower(coalesce(pr.meter, '')) = 'input_audio_tokens' then 'input'
        when lower(coalesce(pr.meter, '')) = 'input_image_tokens' then 'input'
        when lower(coalesce(pr.meter, '')) = 'input_video_tokens' then 'input'
        when lower(coalesce(pr.meter, '')) in ('output_text_tokens', 'output_tokens') then 'output'
        when lower(coalesce(pr.meter, '')) = 'output_audio_tokens' then 'output'
        when lower(coalesce(pr.meter, '')) = 'output_image_tokens' then 'output'
        when lower(coalesce(pr.meter, '')) = 'output_video_tokens' then 'output'
        else null
      end as standard_side,
      case
        when lower(coalesce(pr.meter, '')) in ('input_text_tokens', 'input_tokens') then 'Text Input'
        when lower(coalesce(pr.meter, '')) = 'input_audio_tokens' then 'Audio Input'
        when lower(coalesce(pr.meter, '')) = 'input_image_tokens' then 'Image Input'
        when lower(coalesce(pr.meter, '')) = 'input_video_tokens' then 'Video Input'
        when lower(coalesce(pr.meter, '')) in ('output_text_tokens', 'output_tokens') then 'Text Output'
        when lower(coalesce(pr.meter, '')) = 'output_audio_tokens' then 'Audio Output'
        when lower(coalesce(pr.meter, '')) = 'output_image_tokens' then 'Image Output'
        when lower(coalesce(pr.meter, '')) = 'output_video_tokens' then 'Video Output'
        else null
      end as standard_label,
      case
        when lower(coalesce(pr.meter, '')) in ('input_text_tokens', 'input_tokens', 'output_text_tokens', 'output_tokens') then 0
        when lower(coalesce(pr.meter, '')) in ('input_audio_tokens', 'output_audio_tokens') then 1
        when lower(coalesce(pr.meter, '')) in ('input_image_tokens', 'output_image_tokens') then 2
        when lower(coalesce(pr.meter, '')) in ('input_video_tokens', 'output_video_tokens') then 3
        else 99
      end as standard_priority
    from private.v2_rpc_pricing_compat pr
    where (pr.effective_from is null or pr.effective_from <= now())
      and (pr.effective_to is null or now() < pr.effective_to)
  ),
  provider_rows as (
    select
      pm.*,
      coalesce(
        nullif(btrim(pm.model_id), ''),
        public.resolve_public_model_id(nullif(btrim(pm.api_model_id), ''), pm.provider_id),
        nullif(btrim(pm.api_model_id), '')
      ) as canonical_model_id
    from private.v2_rpc_routes_compat pm
    where pm.api_model_id is not null
      and btrim(pm.api_model_id) <> ''
  ),
  ranked_standard_rules as (
    select
      apr.model_key,
      apr.standard_side,
      apr.standard_label,
      apr.display_unit,
      apr.display_price,
      row_number() over (
        partition by apr.model_key, apr.standard_side
        order by apr.standard_priority asc, apr.display_price asc nulls last, apr.standard_label asc
      ) as row_num
    from active_pricing_rules apr
    where apr.pricing_plan = 'standard'
      and apr.standard_side is not null
      and apr.display_price is not null
      and apr.display_unit is not null
  ),
  standard_price_choices as (
    select
      rsr.model_key,
      max(case when rsr.standard_side = 'input' and rsr.row_num = 1 then rsr.display_price end) as standard_input_price,
      max(case when rsr.standard_side = 'output' and rsr.row_num = 1 then rsr.display_price end) as standard_output_price,
      max(case when rsr.standard_side = 'input' and rsr.row_num = 1 then rsr.standard_label end) as standard_input_price_label,
      max(case when rsr.standard_side = 'input' and rsr.row_num = 1 then rsr.display_unit end) as standard_input_price_unit,
      max(case when rsr.standard_side = 'output' and rsr.row_num = 1 then rsr.standard_label end) as standard_output_price_label,
      max(case when rsr.standard_side = 'output' and rsr.row_num = 1 then rsr.display_unit end) as standard_output_price_unit
    from ranked_standard_rules rsr
    group by rsr.model_key
  ),
  pricing_summary as (
    select
      apr.model_key,
      min(apr.display_price) filter (
        where apr.pricing_plan = 'standard'
          and apr.standard_priority = 0 and apr.standard_side = 'input'
      ) as input_price,
      min(apr.display_price) filter (
        where apr.pricing_plan = 'standard'
          and apr.standard_priority = 0 and apr.standard_side = 'output'
      ) as output_price,
      case
        when min(apr.display_unit) filter (where apr.display_price is not null)
           = max(apr.display_unit) filter (where apr.display_price is not null)
          then min(apr.display_price) filter (
            where apr.display_price is not null
              and apr.display_unit is not null
          )
        else null
      end as from_price,
      case
        when min(apr.display_unit) filter (where apr.display_price is not null)
           = max(apr.display_unit) filter (where apr.display_price is not null)
          then min(apr.display_unit) filter (
            where apr.display_price is not null
              and apr.display_unit is not null
          )
        else null
      end as from_price_unit,
      case
        when apr.model_key like '%:free:%' then 'free'
        when bool_or(apr.pricing_plan = 'standard') then 'standard'
        else min(apr.pricing_plan)
      end as pricing_tier
    from active_pricing_rules apr
    group by apr.model_key
  )
  select
    pm.canonical_model_id as model_id,
    dm.name as model_name,
    dm.release_date::date as model_release_date,
    dm.retirement_date::date as model_retirement_date,
    dm.status as model_status,
    dm.input_types as model_input_types,
    dm.output_types as model_output_types,
    dm.organisation_id,
    org.name as organisation_name,
    coalesce(dm.hidden, false) as hidden,
    pm.provider_api_model_id,
    pm.provider_id,
    pm.api_model_id,
    pm.provider_model_slug,
    pm.is_active_gateway,
    pm.input_modalities,
    pm.output_modalities,
    pm.quantization_scheme,
    pm.context_length,
    pm.max_output_tokens as provider_max_output_tokens,
    pm.effective_from,
    pm.effective_to,
    cap.capability_id,
    cap.params as capability_params,
    cap.status as capability_status,
    cap.max_input_tokens as capability_max_input_tokens,
    cap.max_output_tokens as capability_max_output_tokens,
    provider.api_provider_name,
    provider.link as provider_link,
    ps.input_price,
    ps.output_price,
    spc.standard_input_price,
    spc.standard_output_price,
    spc.standard_input_price_label,
    spc.standard_input_price_unit,
    spc.standard_output_price_label,
    spc.standard_output_price_unit,
    ps.from_price,
    ps.from_price_unit,
    coalesce(ps.pricing_tier, case when pm.api_model_id like '%:free%' then 'free' else 'standard' end) as pricing_tier,
    (pm.api_model_id like '%:free%') as is_free_variant
  from provider_rows pm
  join private.v2_rpc_capabilities_compat cap
    on cap.provider_api_model_id = pm.provider_api_model_id
  left join private.v2_rpc_models_compat dm
    on dm.model_id = pm.canonical_model_id
  left join private.v2_rpc_labs_compat org
    on org.organisation_id = dm.organisation_id
  left join private.v2_rpc_providers_compat provider
    on provider.api_provider_id = pm.provider_id
  left join pricing_summary ps
    on ps.model_key = pm.provider_id || ':' || pm.api_model_id || ':' || cap.capability_id
  left join standard_price_choices spc on spc.model_key = ps.model_key;

REVOKE ALL ON private.monitor_catalogue FROM PUBLIC, anon, authenticated;
GRANT SELECT ON private.monitor_catalogue TO service_role;
