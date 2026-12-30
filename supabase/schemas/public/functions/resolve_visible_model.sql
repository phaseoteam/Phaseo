CREATE OR REPLACE FUNCTION public.resolve_visible_model(p_slug text)
RETURNS text LANGUAGE sql STABLE SECURITY INVOKER SET search_path = ''
AS $$
  SELECT m.model_slug FROM public.v2_models m
  WHERE m.model_slug = coalesce((
    SELECT a.model_slug FROM public.v2_model_aliases a
    WHERE a.alias_slug = lower(btrim(p_slug)) AND a.enabled
  ), lower(btrim(p_slug)))
  AND m.hidden IS FALSE AND lower(btrim(coalesce(m.status, ''))) <> 'disabled';
$$;

REVOKE ALL ON FUNCTION public.resolve_visible_model(text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.resolve_visible_model(text) TO service_role;
