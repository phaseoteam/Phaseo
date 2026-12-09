import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
const { PGlite } = await import(process.env.PGLITE_MODULE ?? '@electric-sql/pglite');

// Last-resort routing ranks survive provider catalog syncs. Runs the migration's real
// apply_provider_catalog_snapshot and promote_provider_catalog_candidate over minimal tables.
const db = new PGlite();
const read = async (path) => (await readFile(new URL(path, import.meta.url), 'utf8')).replace(/\r\n/g, '\n');
const functionBody = (sql) => sql.slice(sql.indexOf('AS $function$'), sql.indexOf('$function$;') + '$function$;'.length);

try {
  const migration = await read('../migrations/20261209123823_sticky_provider_catalog_routing_derank.sql');
  for (const name of ['apply_provider_catalog_snapshot', 'promote_provider_catalog_candidate', 'activate_due_provider_catalog_releases', 'apply_provider_catalog_routing_signals', 'set_v2_admin_model_availability']) {
    assert.ok(migration.includes(functionBody(await read(`../schemas/public/functions/${name}.sql`))), `migration carries the declarative ${name}`);
  }
  assert.match(await read('../schemas/public/tables/provider_catalog_route_candidates.sql'), /"routing_signals"\s+jsonb\s+NOT NULL DEFAULT '\{\}'::jsonb/);

  await db.exec(`
    create role service_role; create role anon; create role authenticated;
    create table public.v2_providers (provider_slug text primary key, name text, status text, base_url text,
      metadata jsonb not null default '{}', routable boolean default false, routing_enabled boolean default false,
      lab_slug text, updated_at timestamptz);
    create table public.provider_onboarding_submissions (provider_slug text, submitted_by uuid,
      provider_review_status text, created_at timestamptz default now());
    create table public.provider_catalog_sources (provider_slug text primary key, status text default 'active',
      created_by uuid, management_mode text default 'remote', catalog_url text, refresh_requested boolean default false,
      next_poll_at timestamptz, poll_interval_seconds integer default 3600);
    create table public.provider_catalog_sync_runs (id uuid primary key, provider_slug text, status text default 'processing',
      created_at timestamptz default now(), review_status text, review_summary jsonb);
    create table public.v2_labs (lab_slug text primary key, status text, metadata jsonb default '{}', updated_at timestamptz);
    create table public.v2_models (model_slug text primary key, lab_slug text, name text, description text,
      hidden boolean default false, metadata jsonb default '{}', released_at timestamptz,
      input_modalities text[], output_modalities text[], updated_at timestamptz);
    create table public.v2_model_aliases (alias_slug text, model_slug text, enabled boolean,
      effective_from timestamptz, effective_to timestamptz);
    create table public.v2_model_provider_routes (provider_model_id text primary key, model_slug text, provider_slug text,
      provider_model_slug text, status text, routing_enabled boolean, provider_availability_status text, phaseo_status text,
      access_scope text, input_modalities text[], output_modalities text[], context_length integer, max_output_tokens integer,
      effective_from timestamptz, effective_to timestamptz, metadata jsonb not null default '{}', updated_at timestamptz,
      created_at timestamptz default clock_timestamp(), is_stealth boolean default false);
    create table public.v2_route_capabilities (provider_model_id text, capability_id text, status text, max_output_tokens integer,
      params jsonb default '{}', effective_from timestamptz, effective_to timestamptz, metadata jsonb not null default '{}',
      updated_at timestamptz, primary key (provider_model_id, capability_id));
    create table public.v2_route_variants (variant_id uuid primary key default gen_random_uuid(), provider_model_id text,
      variant_key text, service_tier_slug text, status text, routing_enabled boolean, endpoint_label text,
      metadata jsonb not null default '{}', updated_at timestamptz, unique (provider_model_id, variant_key));
    create table public.v2_pricing_skus (sku_id uuid primary key default gen_random_uuid(), provider_model_id text,
      route_variant_id uuid, service_tier_slug text, sku_code text, version integer, operation text, status text,
      display_name text, currency text, region text, effective_from timestamptz, effective_to timestamptz,
      metadata jsonb default '{}', updated_at timestamptz);
    create table public.v2_pricing_sku_meters (sku_id uuid, meter_key text, modality text, direction text, unit text,
      unit_quantity numeric, price_nanos numeric, display_label text, display_unit text, metadata jsonb);
    create table public.provider_catalog_models (provider_slug text, model_slug text, provider_model_slug text, name text,
      description text, input_modalities text[], output_modalities text[], context_length integer, max_output_tokens integer,
      availability text, available_from timestamptz, deprecated_at timestamptz, shutdown_at timestamptz, status text,
      last_seen_at timestamptz, source_run_id uuid, metadata jsonb, updated_at timestamptz, canonical_model_slug text,
      unique (provider_slug, model_slug));
    create table public.provider_catalog_model_capabilities (provider_slug text, model_slug text, capability_id text,
      parameters text[], status text, source_run_id uuid, observed_at timestamptz, unique (provider_slug, model_slug, capability_id));
    create table public.provider_catalog_sync_models (run_id uuid, provider_slug text, model_slug text, provider_model_slug text,
      name text, description text, input_modalities text[], output_modalities text[], context_length integer,
      max_output_tokens integer, availability text, available_from timestamptz, deprecated_at timestamptz,
      shutdown_at timestamptz, metadata jsonb, decision text, match_type text, decision_reason text,
      route_projection_status text, route_projection_error text, reviewed_at timestamptz, canonical_model_slug text,
      unique (run_id, model_slug));
    create table public.provider_catalog_sync_model_capabilities (run_id uuid, model_slug text, capability_id text,
      parameters text[], unique (run_id, model_slug, capability_id));
    create table public.provider_catalog_model_requests (provider_slug text, model_slug text, source_run_id uuid, model jsonb,
      status text default 'pending', reason text, updated_at timestamptz, notification_sent_at timestamptz,
      unique (provider_slug, model_slug));
    create table public.provider_catalog_route_candidates (run_id uuid, provider_slug text, submitted_model_slug text,
      canonical_model_slug text, provider_model_slug text, availability text, input_modalities text[] default '{}',
      output_modalities text[] default '{}', context_length integer, max_output_tokens integer, available_from timestamptz,
      deprecated_at timestamptz, shutdown_at timestamptz, capabilities jsonb default '[]', pricing jsonb default '[]',
      service_tiers jsonb default '[]', status text default 'pending_probe', probe_summary jsonb default '{}',
      probed_by uuid, probed_at timestamptz, promoted_at timestamptz, created_at timestamptz default now(),
      updated_at timestamptz default now(), primary key (run_id, submitted_model_slug));
    create function public.canonical_routing_capability_id(value text) returns text language sql immutable as
      $$ select case when value in ('responses', 'chat.completions') then 'text.generate' else value end $$;

    insert into public.v2_providers (provider_slug, name, status, base_url, metadata, routable, routing_enabled)
    values ('empiriolabs', 'EmpirioLabs', 'active', 'https://api.example.invalid',
      '{"adapter_ready":true,"credentials_ready":true}', true, true);
    insert into public.provider_catalog_sources (provider_slug) values ('empiriolabs');
    insert into public.v2_models (model_slug, name) select 'lab/' || slug, slug from unnest(array['resold','native','unlisted','admin','offline','scheduled','scheduled-native']) slug;
  `);
  await db.exec(`
    alter table public.v2_models add column status text default 'active', add column catalogue_status text,
      add column retired_at timestamptz;
    create table public.users (user_id uuid primary key, role text, display_name text);
    insert into public.users (user_id, role) values ('00000000-0000-4000-8000-00000000a0a0', 'admin');
    create table public.v2_catalogue_admin_changes (actor_user_id uuid, resource_type text, resource_id text, action text,
      before_state jsonb, after_state jsonb);
    create table public.v2_catalogue_source_overrides (source_type text, source_key text, disposition text, actor_user_id uuid,
      resource_id text, updated_at timestamptz, primary key (source_type, source_key));
  `);
  await db.exec(migration);

  const model = (slug, availability = 'ready') => ({
    id: `lab/${slug}`, name: slug, providerModelSlug: slug, inputModalities: ['text'], outputModalities: ['text'],
    availability, capabilities: [{ id: 'chat.completions', parameters: ['temperature'] }],
    pricing: [{ meterKey: 'input_tokens', modality: 'text', direction: 'input', unit: 'token', unitQuantity: 1000000,
      priceNanos: 100000000, displayLabel: 'Input', displayUnit: '1M tokens', conditions: [] }],
  });
  const signals = (flags) => ({ source: 'https://api.empiriolabs.ai/v1/models', nativeInference: flags });
  let runNumber = 0;
  const sync = async (models) => {
    const run = `00000000-0000-4000-8000-${String(++runNumber).padStart(12, '0')}`;
    await db.query(`insert into public.provider_catalog_sync_runs (id, provider_slug) values ($1, 'empiriolabs')`, [run]);
    await db.query(`select public.apply_provider_catalog_snapshot('empiriolabs', $1, $2)`, [run, JSON.stringify(models)]);
    return run;
  };
  const state = async (slug) => (await db.query(`
    select route.status as route, route.routing_enabled as enabled, route.metadata -> 'routing_override' as override,
      (select string_agg(cap.status, ',') from public.v2_route_capabilities cap where cap.provider_model_id = route.provider_model_id) as capability,
      (select variant.status from public.v2_route_variants variant where variant.provider_model_id = route.provider_model_id) as variant
    from public.v2_model_provider_routes route where route.provider_model_slug = $1`, [slug])).rows[0];
  const deranked = (row, message) => assert.deepEqual([row.route, row.capability, row.variant, row.enabled], ['degraded', 'degraded', 'degraded', true], message);
  const active = (row, message) => assert.deepEqual([row.route, row.capability, row.variant, row.enabled], ['active', 'active', 'active', true], message);
  const withSignal = (slug, flag, availability) => ({ ...model(slug, availability), routingSignals: signals({ [slug]: flag }) });

  // 1. native_inference=false ranks the route, capability and variant last resort.
  const firstRun = await sync([withSignal('resold', false), withSignal('native', true), model('unlisted'), model('admin'), model('offline')]);
  const resold = await state('resold');
  deranked(resold, 'native_inference=false is last resort');
  assert.equal(resold.override.reason, 'native_inference=false');
  assert.equal(resold.override.set_by, 'provider_catalog_sync');
  assert.equal(resold.override.source, 'https://api.empiriolabs.ai/v1/models');
  active(await state('native'), 'native_inference=true stays active');
  active(await state('unlisted'), 'a missing signal stays active');
  assert.equal((await state('native')).override, null);
  assert.equal((await state('unlisted')).override, null);
  // The signal reaches only the candidate, never stored model snapshots or data policy.
  assert.deepEqual((await db.query(`select routing_signals from public.provider_catalog_route_candidates
    where run_id = $1 and submitted_model_slug = 'lab/resold'`, [firstRun])).rows[0].routing_signals, signals({ resold: false }));
  assert.equal((await db.query(`select count(*)::int as n from public.provider_catalog_sync_models where metadata::text like '%routingSignals%'`)).rows[0].n, 0);
  assert.equal((await db.query(`select count(*)::int as n from public.v2_route_capabilities where metadata ? 'data_policy' or metadata ? 'catalog_data_policy'`)).rows[0].n, 0);

  // 2. An operator derank survives a re-promote, including the disabled route below.
  const operatorOverride = { status: 'degraded', reason: 'EmpirioLabs native_inference=false (resold, not self-hosted)',
    source: 'https://api.empiriolabs.ai/v1/models', set_at: '2026-12-09', set_by: 'admin' };
  await db.query(`update public.v2_model_provider_routes set status = 'degraded',
    metadata = metadata || jsonb_build_object('routing_override', $1::jsonb) where provider_model_slug in ('admin', 'offline')`, [JSON.stringify(operatorOverride)]);
  // The plain list failed to load: no signals. Existing overrides stay and none are added.
  await sync([model('resold'), model('native'), model('unlisted'), model('admin'), model('offline')]);
  deranked(await state('resold'), 'a sync-owned override stays without a fresh signal');
  const admin = await state('admin');
  deranked(admin, 'operator override survives a re-promote');
  assert.deepEqual(admin.override, operatorOverride, 'routing_override metadata is kept');
  active(await state('native'), 'no override is added without a signal');

  // 3. native_inference=true clears only a sync-owned override; the operator's wins.
  await sync([withSignal('resold', true), model('native'), model('unlisted'), withSignal('admin', true), withSignal('offline', false, 'not_ready')]);
  const relisted = await state('resold');
  active(relisted, 'native_inference=true restores a sync-deranked route');
  assert.equal(relisted.override, null);
  deranked(await state('admin'), 'native_inference=true does not clear an operator override');

  // 4. A disabled route is never upgraded to last resort.
  const offline = await state('offline');
  assert.deepEqual([offline.route, offline.capability, offline.variant, offline.enabled], ['disabled', 'internal_testing', 'disabled', false]);
  assert.deepEqual(offline.override, operatorOverride);

  // 5. Feed unchanged (HTTP 304): a fresh signal applies to existing routes under the same rules.
  const applySignals = async (flags) => (await db.query(`select public.apply_provider_catalog_routing_signals('empiriolabs', $1) as n`,
    [JSON.stringify(signals(flags))])).rows[0].n;
  const stamps = async () => (await db.query(`select string_agg(provider_model_id || '=' || updated_at::text, ',' order by provider_model_id) as s
    from (select provider_model_id, updated_at from public.v2_model_provider_routes
      union all select provider_model_id, updated_at from public.v2_route_capabilities
      union all select provider_model_id, updated_at from public.v2_route_variants) rows`)).rows[0].s;
  assert.equal(await applySignals({ native: false, admin: true, offline: true }), 1, 'only the changed route is written');
  const nativeNow = await state('native');
  deranked(nativeNow, 'native_inference=false on a 304 ranks an active route last resort');
  assert.equal(nativeNow.override.set_by, 'provider_catalog_sync');
  deranked(await state('admin'), 'native_inference=true on a 304 keeps an operator override');
  assert.deepEqual((await state('admin')).override, operatorOverride);
  assert.deepEqual((await state('offline')).override, operatorOverride);
  active(await state('unlisted'), 'a missing signal on a 304 changes nothing');
  const before = await stamps();
  assert.equal(await applySignals({ native: false, admin: true, offline: true }), 0, 'a repeated signal changes nothing');
  assert.equal(await db.query(`select public.apply_provider_catalog_routing_signals('empiriolabs', '{}') as n`).then((r) => r.rows[0].n), 0, 'no signal changes nothing');
  assert.equal(await stamps(), before, 'no rows are rewritten when nothing changes');
  assert.equal(await applySignals({ native: true }), 1);
  const restored = await state('native');
  active(restored, 'native_inference=true on a 304 restores a sync-deranked route');
  assert.equal(restored.override, null);
  // A sync-owned override on a disabled route is cleared without raising its state.
  await db.query(`update public.v2_model_provider_routes set metadata = jsonb_set(metadata, '{routing_override,set_by}', '"provider_catalog_sync"')
    where provider_model_slug = 'offline'`);
  assert.equal(await applySignals({ offline: true }), 1);
  const offlineNow = await state('offline');
  assert.deepEqual([offlineNow.route, offlineNow.capability, offlineNow.variant, offlineNow.enabled, offlineNow.override],
    ['disabled', 'internal_testing', 'disabled', false, null], 'a disabled route is never raised');
  // An operator's own capability derank survives the sync's derank and restore.
  await db.query(`update public.v2_route_capabilities cap set status = 'degraded' from public.v2_model_provider_routes route
    where route.provider_model_id = cap.provider_model_id and route.provider_model_slug = 'native'`);
  assert.equal(await applySignals({ native: false }), 1);
  assert.equal(await applySignals({ native: true }), 1);
  const operatorCapability = await state('native');
  assert.deepEqual([operatorCapability.route, operatorCapability.capability, operatorCapability.variant, operatorCapability.override],
    ['active', 'degraded', 'active', null], 'only children the sync lowered are restored');
  // A catalog edit queued during the poll wins: the stale poll writes nothing.
  await db.query(`update public.provider_catalog_sources set refresh_requested = true where provider_slug = 'empiriolabs'`);
  assert.equal(await applySignals({ native: false }), 0, 'a pending refresh skips the unchanged-feed signals');
  assert.equal((await state('native')).route, 'active');
  await db.query(`update public.provider_catalog_sources set refresh_requested = false where provider_slug = 'empiriolabs'`);

  // 6. A scheduled release keeps a derank when it activates.
  const later = new Date(Date.now() + 86_400_000).toISOString();
  const scheduled = (slug, flag) => ({ ...withSignal(slug, flag), availableFrom: later });
  await sync([model('resold'), model('native'), model('unlisted'), model('admin'), model('offline'),
    scheduled('scheduled', false), scheduled('scheduled-native', true)]);
  for (const slug of ['scheduled', 'scheduled-native']) {
    const row = await state(slug);
    assert.deepEqual([row.route, row.enabled], ['disabled', false], `${slug} waits for its release`);
  }
  assert.equal((await state('scheduled')).override.set_by, 'provider_catalog_sync');
  await db.query(`update public.v2_model_provider_routes set effective_from = now() - interval '1 minute'
    where provider_model_slug in ('scheduled', 'scheduled-native')`);
  assert.equal((await db.query(`select public.activate_due_provider_catalog_releases() as n`)).rows[0].n, 2);
  deranked(await state('scheduled'), 'a deranked release activates as degraded on route, capability and variant');
  active(await state('scheduled-native'), 'a release without an override activates as active');
  assert.equal((await db.query(`select provider_availability_status as s from public.v2_model_provider_routes
    where provider_model_slug = 'scheduled'`)).rows[0].s, 'available', 'a ready release is still available');

  // 7. An existing degraded override on a route still ranked active is applied; its metadata is kept.
  await db.query(`update public.v2_model_provider_routes set metadata = metadata || jsonb_build_object('routing_override', $1::jsonb)
    where provider_model_slug = 'scheduled-native'`, [JSON.stringify(operatorOverride)]);
  assert.equal(await applySignals({ 'scheduled-native': false }), 1);
  const pinned = await state('scheduled-native');
  deranked(pinned, 'an operator override on an active route lowers it on the next signal');
  assert.deepEqual(pinned.override, operatorOverride, 'the operator override is not replaced');
  assert.equal(await applySignals({ 'scheduled-native': false }), 0, 'an applied override needs no further write');
  assert.equal(await applySignals({ 'scheduled-native': true }), 0, 'native_inference=true never clears an operator override');

  // 8. A staged sync-deranked offer can be published, before and after native_inference=true clears its override.
  const setAvailable = async (slug, available) => (await db.query(
    `select public.set_v2_admin_model_availability('00000000-0000-4000-8000-00000000a0a0', $1, $2) as r`, [`lab/${slug}`, available])).rows[0].r;
  assert.equal(await applySignals({ unlisted: false }), 1);
  deranked(await state('unlisted'), 'native_inference=false on a 304 lowers the route');
  await setAvailable('unlisted', false);
  const staged = await state('unlisted');
  assert.deepEqual([staged.route, staged.enabled], ['degraded', false], 'staging keeps the rank and turns routing off');
  await setAvailable('unlisted', true);
  deranked(await state('unlisted'), 'a staged sync-deranked offer publishes and keeps its last-resort rank');
  await setAvailable('unlisted', false);
  assert.equal(await applySignals({ unlisted: true }), 1, 'native_inference=true clears the override on a staged route');
  const stagedRestored = await state('unlisted');
  assert.deepEqual([stagedRestored.route, stagedRestored.capability, stagedRestored.enabled, stagedRestored.override],
    ['active', 'internal_testing', false, null], 'the staged route regains its rank but stays staged');
  await setAvailable('unlisted', true);
  active(await state('unlisted'), 'the staged offer publishes as active once the override is cleared');

  console.log('Provider catalog routing override passed: native=false derank, native=true and missing stay active, operator override survives, list failure keeps ranks, disabled not upgraded, 304 signals applied, scheduled release keeps derank, staged derank publishes');
} finally { await db.close(); }
