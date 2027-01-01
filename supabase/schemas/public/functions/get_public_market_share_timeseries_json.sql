CREATE OR REPLACE FUNCTION public.get_public_market_share_timeseries_json(
  p_dimension text, p_time_range text, p_bucket_size text, p_top_n integer
) RETURNS jsonb LANGUAGE sql STABLE SET search_path TO '' SET timezone TO 'UTC' AS $function$
  select coalesce(jsonb_agg(r order by r.bucket, r.requests desc, r.name), '[]'::jsonb)
  from public.get_public_market_share_timeseries(p_dimension, p_time_range, p_bucket_size, p_top_n) r;
$function$;

REVOKE ALL ON FUNCTION public.get_public_market_share_timeseries_json(text, text, text, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.get_public_market_share_timeseries_json(text, text, text, integer) TO service_role;
