// Workspace restricted mode: sign-up domain blocklist, staff restriction RPCs, client access and
// the gateway request context. Run: node supabase/tests/workspace-restricted-mode.test.mjs
// (set PGLITE_MODULE to a pglite dist/index.js file URL when it is not installed here).
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const { PGlite } = await import(process.env.PGLITE_MODULE ?? '@electric-sql/pglite');

const migrationName = '20261201115800_workspace_restricted_mode.sql';
const migration = await readFile(new URL(`../migrations/${migrationName}`, import.meta.url), 'utf8');
const schema = (path) => readFile(new URL(`../schemas/${path}`, import.meta.url), 'utf8').then((text) => text.replace(/\r\n/g, '\n').trimEnd());

// The migration carries every declarative definition it changes, verbatim.
for (const path of [
  'public/tables/signup_domain_blocklist.sql',
  'public/tables/workspace_restriction_events.sql',
  'private/functions/blocked_signup_domain.sql',
  'private/functions/apply_workspace_signup_restriction.sql',
  'public/functions/set_workspace_restriction.sql',
  'public/functions/admin_list_workspace_restrictions.sql',
  'private/functions/gateway_context_access.sql',
  'public/functions/gateway_fetch_request_context_without_workspace_budget.sql',
  'private/functions/refuse_restricted_workspace_write.sql',
]) {
  assert.ok(migration.includes(await schema(path)), `migration includes ${path}`);
}
// The database backstop: the same triggers in the migration and in each table's declarative file.
const guardTriggers = [
  ['keys', 'refuse_restricted_workspace_insert', 'BEFORE INSERT'],
  ['management_keys', 'refuse_restricted_workspace_insert', 'BEFORE INSERT'],
  ['byok_keys', 'refuse_restricted_workspace_insert', 'BEFORE INSERT'],
  ['workspace_invites', 'refuse_restricted_workspace_insert', 'BEFORE INSERT'],
  ['workspace_join_requests', 'refuse_restricted_workspace_insert', 'BEFORE INSERT'],
  ['workspaces', 'refuse_restricted_workspace_delete', 'BEFORE DELETE'],
];
for (const [table, name, timing] of guardTriggers) {
  const body = `${name}\n  ${timing} ON public.${table}\n  FOR EACH ROW\n  EXECUTE FUNCTION private.refuse_restricted_workspace_write();`;
  assert.ok(migration.includes(`CREATE OR REPLACE TRIGGER ${body}`), `migration creates ${name} on ${table}`);
  assert.ok((await schema(`public/tables/${table}.sql`)).includes(`CREATE TRIGGER ${body}`), `${table}.sql declares ${name}`);
}
const manifest = JSON.parse(await readFile(new URL('../schemas/.pgdelta-export.json', import.meta.url), 'utf8'));
for (const list of ['loadOrder', 'files']) {
  assert.ok(manifest[list].includes('private/functions/refuse_restricted_workspace_write.sql'), `manifest ${list} lists the guard function`);
}
const workspacesSchema = await schema('public/tables/workspaces.sql');
assert.match(workspacesSchema, /"restricted_at"\s+timestamp with time zone,/);
assert.match(workspacesSchema, /AFTER UPDATE OF tier, billing_mode, restricted_at ON public\.workspaces/);
assert.match(workspacesSchema, /EXECUTE FUNCTION private\.apply_workspace_signup_restriction\(\)/);
// Members must never be able to clear their own restriction: no client grant names the column.
assert.doesNotMatch(workspacesSchema, /GRANT[^;]*restricted_at[^;]*TO "(authenticated|anon)"/);
assert.doesNotMatch(migration, /GRANT[^;]*restricted_at/);
assert.doesNotMatch(migration, /\b(DROP|TRUNCATE|DELETE FROM)\b/i);

const db = new PGlite();
const wsA = '10000000-0000-4000-8000-000000000001';
const keyA = '20000000-0000-4000-8000-000000000001';
const route = '30000000-0000-4000-8000-000000000001';
const sku = '40000000-0000-4000-8000-000000000001';
const staff = '90000000-0000-4000-8000-000000000001';
const users = {
  owner: '70000000-0000-4000-8000-000000000001',
  bot: '70000000-0000-4000-8000-000000000002',
  subBot: '70000000-0000-4000-8000-000000000003',
  normal: '70000000-0000-4000-8000-000000000004',
  disabled: '70000000-0000-4000-8000-000000000005',
};
const rows = async (sql, params = []) => (await db.query(sql, params)).rows;
const one = async (sql, params = []) => (await rows(sql, params))[0];
const bundle = async () => (await one(
  'select public.gateway_fetch_request_context_bundle($1,$2,$3,$4,$5) as value', [wsA, 'lab/model', 'responses', keyA, false])).value;
const legacy = async () => (await one(
  'select public.gateway_fetch_request_context_without_workspace_budget($1,$2,$3,$4) as value', [wsA, 'lab/model', 'responses', keyA])).value;
const createWorkspace = async (owner, slug) => (await one(
  'insert into public.workspaces(id,name,slug,owner_user_id,created_at,billing_mode) values (gen_random_uuid(),$2,$2,$1,now(),$3) returning id, restricted_at',
  [owner, slug, 'wallet']));

try {
  await db.exec(await readFile(new URL('./fixtures/context-bundle-before.sql', import.meta.url), 'utf8'));
  await db.exec(await readFile(new URL('../migrations/20260916121303_gateway_context_bundle.sql', import.meta.url), 'utf8'));
  // Objects the migration depends on that the context fixture does not have.
  await db.exec(`
    create schema if not exists auth;
    create table auth.users (id uuid primary key, email text);
    create table public.test_publications (workspace_id uuid, at timestamptz default now());
    create or replace function private.capture_gateway_workspace_publication() returns trigger language plpgsql as $$
    begin insert into public.test_publications(workspace_id) values (new.id); return null; end $$;
    alter table public.workspaces alter column id set default gen_random_uuid();
    alter table public.workspaces add primary key (id);
    -- Catalogue helper the legacy context path calls after the key check under test.
    create or replace function public.resolve_catalog_data_policy(text, text) returns jsonb language sql as $$select '{}'::jsonb$$;
    alter table public.byok_keys add column if not exists name text;
    grant usage on schema public, private, auth to anon, authenticated, service_role;
    grant select on public.workspaces to authenticated;
    grant update (name) on public.workspaces to authenticated;
    -- Tables the database backstop guards that the context fixture does not have, trimmed.
    create table public.management_keys (id uuid primary key default gen_random_uuid(), workspace_id uuid not null, name text);
    create table public.workspace_invites (id uuid primary key default gen_random_uuid(), workspace_id uuid not null, role text);
    create table public.workspace_join_requests (id uuid primary key default gen_random_uuid(), workspace_id uuid not null, requester_user_id uuid);
    grant all on public.keys, public.management_keys, public.byok_keys, public.workspace_invites, public.workspace_join_requests, public.workspaces to service_role;
  `);
  await db.exec(migration);

  // Sign-up auto-restriction (BEFORE INSERT on workspaces, any creation path).
  await db.query(`insert into auth.users(id,email) values
    ($1,'owner@example.com'),($2,'RH3F24170C@EUPLOADING.COM'),($3,'x@mail.euploading.com'),($4,'person@noteuploading.com'),($5,'p@disabled.test')`,
    [users.owner, users.bot, users.subBot, users.normal, users.disabled]);
  await db.exec(`insert into public.signup_domain_blocklist(domain,enabled) values ('disabled.test',false)`);
  await assert.rejects(db.exec(`insert into public.signup_domain_blocklist(domain) values ('Bad Domain')`), /signup_domain_blocklist_domain_format/);

  const botWs = await createWorkspace(users.bot, 'bot-personal');
  assert.ok(botWs.restricted_at, 'blocklisted domain starts restricted (case-insensitive)');
  assert.ok((await createWorkspace(users.subBot, 'sub-personal')).restricted_at, 'subdomain of a blocklisted domain');
  assert.equal((await createWorkspace(users.normal, 'normal-personal')).restricted_at, null, 'suffix without a dot is not a match');
  assert.equal((await createWorkspace(users.disabled, 'disabled-personal')).restricted_at, null, 'disabled blocklist row is ignored');
  assert.ok((await createWorkspace(users.bot, 'bot-second-team')).restricted_at, 'a restricted owner cannot start over');
  const autoEvent = await one('select action, source, reason, actor_user_id from public.workspace_restriction_events where workspace_id=$1', [botWs.id]);
  assert.deepEqual({ ...autoEvent }, { action: 'restricted', source: 'automatic', reason: 'Owner email domain is on the sign-up blocklist (euploading.com)', actor_user_id: null });

  // Client roles: no access to staff tables or tools, and no way to clear the flag.
  for (const role of ['anon', 'authenticated']) {
    await db.exec(`set role ${role}`);
    await assert.rejects(db.query('select * from public.signup_domain_blocklist'), /permission denied/);
    await assert.rejects(db.query('select * from public.workspace_restriction_events'), /permission denied/);
    await assert.rejects(db.query('select public.set_workspace_restriction($1,false,$2,null)', [botWs.id, 'self']), /permission denied/);
    await assert.rejects(db.query('select * from public.admin_list_workspace_restrictions()'), /permission denied/);
    await db.exec('reset role');
  }
  await db.exec('set role authenticated');
  await assert.rejects(db.query('update public.workspaces set restricted_at=null where id=$1', [botWs.id]), /permission denied/);
  await db.exec('reset role');

  // Gateway request context: both the bundle and the legacy path refuse the key.
  await db.exec(`
    insert into public.workspaces(id,name,slug,owner_user_id,billing_mode,created_at) values ('${wsA}','A','a','${users.owner}','wallet',now());
    insert into public.workspace_settings(workspace_id,routing_mode) values ('${wsA}','balanced');
    insert into public.keys(id,workspace_id,status,soft_blocked,daily_limit_requests,created_at) values ('${keyA}','${wsA}','active',false,0,now());
    insert into public.wallets(workspace_id,balance_nanos,reserved_nanos) values ('${wsA}',5000000000,0);
    insert into public.v2_models(model_slug,status,hidden,input_modalities,output_modalities) values ('lab/model','active',false,array['text'],array['text']);
    insert into public.v2_providers(provider_slug,status,routing_enabled,metadata) values ('test','active',true,'{}');
    insert into public.v2_model_provider_routes(provider_model_id,provider_slug,model_slug,provider_model_slug,status,routing_enabled,input_modalities,output_modalities,metadata)
      values ('${route}','test','lab/model','upstream-model','active',true,array['text'],array['text'],'{}');
    insert into public.v2_route_capabilities(provider_model_id,capability_id,status,params,created_at) values ('${route}','responses','active','{}',now());
    insert into public.v2_pricing_skus(sku_id,provider_model_id,operation,status,currency,metadata,updated_at) values ('${sku}','${route}','text.generate','active','USD','{}',now());
  `);
  await db.exec('set role service_role');
  assert.deepEqual((await bundle()).context.key_ok, { ok: true, mode: 'first_party' });
  assert.deepEqual((await legacy()).key_ok, { ok: true, mode: 'first_party' });
  await db.exec('reset role');

  const publicationsBefore = Number((await one('select count(*)::int as n from public.test_publications')).n);
  await db.exec('set role service_role');
  await assert.rejects(db.query('select * from public.set_workspace_restriction($1,true,$2,$3)', [wsA, '  ', staff]), /restriction_reason_required/);
  await assert.rejects(db.query('select * from public.set_workspace_restriction($1,true,$2,$3)', ['10000000-0000-4000-8000-0000000000ff', 'x', staff]), /workspace_not_found/);
  const restricted = await one('select * from public.set_workspace_restriction($1,true,$2,$3)', [wsA, 'Automated sign-ups', staff]);
  assert.equal(restricted.changed, true);
  assert.ok(restricted.restricted_at);
  assert.equal((await one('select * from public.set_workspace_restriction($1,true,$2,$3)', [wsA, 'again', staff])).changed, false, 'no-op when already restricted');
  const expected = { ok: false, mode: 'first_party', reason: 'workspace_restricted' };
  assert.deepEqual((await bundle()).context.key_ok, expected);
  assert.deepEqual((await legacy()).key_ok, expected);
  // Free and paid models alike: the refusal is on the key, before any model or price lookup matters.
  assert.deepEqual((await one('select public.gateway_fetch_request_context_without_workspace_budget($1,$2,$3,$4) as value', [wsA, 'phaseo/free', 'chat.completions', keyA])).value.key_ok, expected);

  const listed = await rows('select * from public.admin_list_workspace_restrictions()');
  assert.ok(listed.some((row) => row.workspace_id === wsA && row.last_reason === 'Automated sign-ups' && row.last_actor_id === staff && row.last_source === 'admin'));
  assert.ok(listed.every((row) => row.restricted_at !== null));
  const byDomain = await rows("select * from public.admin_list_workspace_restrictions('@euploading.com')");
  // The bot's two workspaces; "@domain" matches that exact domain, not mail.euploading.com.
  assert.equal(byDomain.length, 2);
  assert.equal((await rows('select * from public.admin_list_workspace_restrictions($1)', [wsA])).length, 1);
  assert.equal((await rows("select * from public.admin_list_workspace_restrictions('owner@example.com')")).length, 1);

  // Database backstop, for the service role too (web-api and the gateway write with it): nothing
  // can be added to a restricted workspace and it cannot be deleted; existing keys can still be revoked.
  const guardedInserts = {
    keys: `insert into public.keys(id,workspace_id,status,created_at) values (gen_random_uuid(),'${wsA}','active',now())`,
    management_keys: `insert into public.management_keys(workspace_id,name) values ('${wsA}','m')`,
    byok_keys: `insert into public.byok_keys(id,workspace_id,provider_id,enabled) values (gen_random_uuid(),'${wsA}','openai',true)`,
    workspace_invites: `insert into public.workspace_invites(workspace_id,role) values ('${wsA}','member')`,
    workspace_join_requests: `insert into public.workspace_join_requests(workspace_id,requester_user_id) values ('${wsA}','${users.normal}')`,
  };
  for (const [table, sql] of Object.entries(guardedInserts)) {
    await assert.rejects(db.exec(sql), /workspace_restricted/, `no new ${table} row for a restricted workspace`);
  }
  await assert.rejects(db.query('delete from public.workspaces where id=$1', [wsA]), /workspace_restricted/, 'a restricted workspace cannot be deleted');
  await assert.rejects(db.query('delete from public.workspaces where id=$1', [botWs.id]), /workspace_restricted/, 'nor an auto-restricted one');
  await db.exec('reset role');
  const spareKey = '20000000-0000-4000-8000-0000000000aa';
  await db.exec(`alter table public.keys disable trigger refuse_restricted_workspace_insert;
    insert into public.keys(id,workspace_id,status,created_at) values ('${spareKey}','${wsA}','active',now());
    alter table public.keys enable trigger refuse_restricted_workspace_insert;`);
  await db.exec('set role service_role');
  await db.query(`update public.keys set status='revoked' where id=$1`, [spareKey]);
  assert.equal((await one('select status from public.keys where id=$1', [spareKey])).status, 'revoked', 'revoking still works');

  // Unrestricting restores access; nothing is removed and history is kept.
  const unrestricted = await one('select * from public.set_workspace_restriction($1,false,$2,$3)', [wsA, 'Verified customer', staff]);
  assert.equal(unrestricted.changed, true);
  assert.equal(unrestricted.restricted_at, null);
  assert.deepEqual((await bundle()).context.key_ok, { ok: true, mode: 'first_party' });
  for (const sql of Object.values(guardedInserts)) await db.exec(sql);
  const unrestrictedWs = await one("select id from public.workspaces where slug='normal-personal'");
  await db.query('delete from public.workspaces where id=$1', [unrestrictedWs.id]);
  assert.equal((await rows('select id from public.workspaces where id=$1', [unrestrictedWs.id])).length, 0, 'an unrestricted workspace can still be deleted');
  await db.exec('reset role');
  assert.equal(Number((await one('select count(*)::int as n from public.keys where id=$1 and status=$2', [keyA, 'active'])).n), 1);
  const history = await rows('select action from public.workspace_restriction_events where workspace_id=$1 order by created_at, action', [wsA]);
  assert.deepEqual(history.map((row) => row.action).sort(), ['restricted', 'unrestricted']);
  // Each real change queued a gateway cache publication; the no-op did not.
  assert.equal(Number((await one('select count(*)::int as n from public.test_publications')).n) - publicationsBefore, 2);

  console.log('Workspace restricted mode SQL: blocklist auto-restriction, inheritance, client lockout, staff RPCs, history, gateway context refusal and publication passed.');
} finally {
  await db.close();
}
