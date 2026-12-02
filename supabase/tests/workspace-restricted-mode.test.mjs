// Workspace restricted mode: sign-up domain blocklist, staff restriction RPCs, client access and
// the gateway request context. Run: node supabase/tests/workspace-restricted-mode.test.mjs
// (set PGLITE_MODULE to a pglite dist/index.js file URL when it is not installed here).
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const { PGlite } = await import(process.env.PGLITE_MODULE ?? '@electric-sql/pglite');

const migrationName = '20261201115800_workspace_restricted_mode.sql';
const migration = await readFile(new URL(`../migrations/${migrationName}`, import.meta.url), 'utf8');
// Restricted mode as a denylist: the key-table backstop triggers are dropped, the rest stay.
const softenName = '20261202102500_soften_workspace_restricted_mode.sql';
const soften = await readFile(new URL(`../migrations/${softenName}`, import.meta.url), 'utf8');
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
  'public/functions/delete_owned_team_workspace.sql',
]) {
  assert.ok(migration.includes(await schema(path)), `migration includes ${path}`);
}
// The guard function's latest definition is the one the softening migration carries.
assert.ok(soften.includes(await schema('private/functions/refuse_restricted_workspace_write.sql')), 'soften migration includes the guard function');
assert.doesNotMatch(soften.replace(/\$function\$[\s\S]*?\$function\$/g, ''), /\b(DROP TABLE|DROP COLUMN|TRUNCATE|DELETE FROM)\b/i);
// The database backstop: the same triggers in the migration and in each table's declarative file.
const droppedTables = ['keys', 'management_keys', 'byok_keys'];
for (const table of droppedTables) {
  for (const name of ['refuse_restricted_workspace_insert', 'refuse_restricted_workspace_move']) {
    assert.ok(soften.includes(`DROP TRIGGER IF EXISTS ${name} ON public.${table};`), `soften migration drops ${name} on ${table}`);
    assert.ok(!(await schema(`public/tables/${table}.sql`)).includes(name), `${table}.sql no longer declares ${name}`);
  }
}
const guardTriggers = [
  ['workspace_invites', 'refuse_restricted_workspace_insert', 'BEFORE INSERT'],
  ['workspace_join_requests', 'refuse_restricted_workspace_insert', 'BEFORE INSERT'],
  ['workspaces', 'refuse_restricted_workspace_delete', 'BEFORE DELETE'],
];
for (const [table, name, timing] of guardTriggers) {
  const body = `${name}\n  ${timing} ON public.${table}\n  FOR EACH ROW\n  EXECUTE FUNCTION private.refuse_restricted_workspace_write();`;
  assert.ok(migration.includes(`CREATE OR REPLACE TRIGGER ${body}`), `migration creates ${name} on ${table}`);
  assert.ok((await schema(`public/tables/${table}.sql`)).includes(`CREATE TRIGGER ${body}`), `${table}.sql declares ${name}`);
}
// Moving a row into a restricted workspace (UPDATE OF workspace_id) is refused like an insert.
for (const [table] of guardTriggers.filter(([table]) => table !== 'workspaces')) {
  const body = `refuse_restricted_workspace_move\n  BEFORE UPDATE OF workspace_id ON public.${table}\n  FOR EACH ROW\n  WHEN ((old.workspace_id IS DISTINCT FROM new.workspace_id))\n  EXECUTE FUNCTION private.refuse_restricted_workspace_write();`;
  assert.ok(migration.includes(`CREATE OR REPLACE TRIGGER ${body}`), `migration creates the move trigger on ${table}`);
  assert.ok((await schema(`public/tables/${table}.sql`)).includes(`CREATE TRIGGER ${body}`), `${table}.sql declares the move trigger`);
}
// The backstop locks the workspace row (FOR KEY SHARE) before reading the flag, so it waits for
// set_workspace_restriction's FOR UPDATE instead of reading the pre-restriction value.
assert.match(await schema('private/functions/refuse_restricted_workspace_write.sql'), /where w\.id = new\.workspace_id\n  for key share;/);
// The staff list picks the latest event by the identity column, not by created_at.
assert.match(await schema('public/functions/admin_list_workspace_restrictions.sql'), /order by ev\.seq desc/);
assert.match(await schema('public/tables/workspace_restriction_events.sql'), /"seq"\s+bigint\s+GENERATED ALWAYS AS IDENTITY NOT NULL,/);
const manifest = JSON.parse(await readFile(new URL('../schemas/.pgdelta-export.json', import.meta.url), 'utf8'));
for (const list of ['loadOrder', 'files']) {
  assert.ok(manifest[list].includes('private/functions/refuse_restricted_workspace_write.sql'), `manifest ${list} lists the guard function`);
  assert.ok(manifest[list].includes('public/functions/delete_owned_team_workspace.sql'), `manifest ${list} lists the team delete function`);
}
const workspacesSchema = await schema('public/tables/workspaces.sql');
assert.match(workspacesSchema, /"restricted_at"\s+timestamp with time zone,/);
assert.match(workspacesSchema, /AFTER UPDATE OF tier, billing_mode, restricted_at ON public\.workspaces/);
assert.match(workspacesSchema, /EXECUTE FUNCTION private\.apply_workspace_signup_restriction\(\)/);
// Members must never be able to clear their own restriction: no client grant names the column.
assert.doesNotMatch(workspacesSchema, /GRANT[^;]*restricted_at[^;]*TO "(authenticated|anon)"/);
assert.doesNotMatch(migration, /GRANT[^;]*restricted_at/);
assert.doesNotMatch(migration.replace(/\$function\$[\s\S]*?\$function\$/g, ''), /\b(DROP|TRUNCATE|DELETE FROM)\b/i);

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
    create table public.users (user_id uuid primary key, default_workspace_id uuid);
    create table public.workspace_members (workspace_id uuid not null, user_id uuid not null, role text);
    grant all on public.users, public.workspace_members, public.wallets to service_role;
    grant all on public.keys, public.management_keys, public.byok_keys, public.workspace_invites, public.workspace_join_requests, public.workspaces to service_role;
  `);
  await db.exec(migration);
  await db.exec(soften);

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

  // Database backstop, for the service role too (web-api and the gateway write with it): no invite
  // or join request can be added to a restricted workspace and it cannot be deleted. Keys,
  // management keys and BYOK keys can be created (the gateway refuses the keys anyway).
  const allowedInserts = {
    keys: `insert into public.keys(id,workspace_id,status,created_at) values (gen_random_uuid(),'${wsA}','active',now())`,
    management_keys: `insert into public.management_keys(workspace_id,name) values ('${wsA}','m')`,
    byok_keys: `insert into public.byok_keys(id,workspace_id,provider_id,enabled) values (gen_random_uuid(),'${wsA}','openai',true)`,
  };
  for (const sql of Object.values(allowedInserts)) await db.exec(sql);
  const guardedInserts = {
    workspace_invites: `insert into public.workspace_invites(workspace_id,role) values ('${wsA}','member')`,
    workspace_join_requests: `insert into public.workspace_join_requests(workspace_id,requester_user_id) values ('${wsA}','${users.normal}')`,
  };
  for (const [table, sql] of Object.entries(guardedInserts)) {
    await assert.rejects(db.exec(sql), /workspace_restricted/, `no new ${table} row for a restricted workspace`);
  }
  await assert.rejects(db.query('delete from public.workspaces where id=$1', [wsA]), /workspace_restricted/, 'a restricted workspace cannot be deleted');
  await assert.rejects(db.query('delete from public.workspaces where id=$1', [botWs.id]), /workspace_restricted/, 'nor an auto-restricted one');
  const spareKey = '20000000-0000-4000-8000-0000000000aa';
  await db.query(`insert into public.keys(id,workspace_id,status,created_at) values ($1,$2,'active',now())`, [spareKey, wsA]);
  // The new key is still refused by the gateway context while the workspace is restricted.
  assert.deepEqual((await one('select public.gateway_fetch_request_context_without_workspace_budget($1,$2,$3,$4) as value', [wsA, 'lab/model', 'responses', spareKey])).value.key_ok, expected);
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

  // Moving rows: an invite or key cannot be re-pointed at a restricted workspace, other updates still work.
  await db.exec('set role service_role');
  const wsOpen = (await one("select id from public.workspaces where slug='disabled-personal'")).id;
  const movable = await one(`insert into public.workspace_invites(workspace_id,role) values ($1,'member') returning id`, [wsOpen]);
  await assert.rejects(db.query('update public.workspace_invites set workspace_id=$1 where id=$2', [botWs.id, movable.id]), /workspace_restricted/, 'no invite moved into a restricted workspace');
  await db.query("update public.workspace_invites set role='admin', workspace_id=workspace_id where id=$1", [movable.id]);
  assert.equal((await one('select role from public.workspace_invites where id=$1', [movable.id])).role, 'admin', 'updates that keep the workspace still work');
  // Keys are no longer guarded: one can move into a restricted workspace (where the gateway refuses it), and back.
  await db.query('update public.keys set workspace_id=$1 where id=$2', [botWs.id, keyA]);
  await db.query('update public.keys set workspace_id=$1 where id=$2', [wsA, keyA]);
  await db.query('update public.workspace_invites set workspace_id=$1 where id=$2', [wsA, movable.id]);
  assert.equal((await one('select workspace_id from public.workspace_invites where id=$1', [movable.id])).workspace_id, wsA, 'moving between unrestricted workspaces still works');
  await db.exec('reset role');

  // Event order follows seq, which is assigned under the workspace lock, not created_at (transaction start).
  await db.query("update public.workspace_restriction_events set created_at = now() - interval '1 day' where workspace_id=$1 and action='unrestricted'", [wsA]);
  const latest = await one('select last_action from public.admin_list_workspace_restrictions($1)', [wsA]);
  assert.equal(latest.last_action, 'unrestricted', 'the latest transition wins even with an older created_at');
  const seqs = await rows('select action, seq from public.workspace_restriction_events where workspace_id=$1 order by seq', [wsA]);
  assert.deepEqual(seqs.map((row) => row.action), ['restricted', 'unrestricted']);
  await assert.rejects(db.query("insert into public.workspace_restriction_events(seq,workspace_id,action,source,reason) values (1,$1,'restricted','admin','x')", [wsA]), /cannot insert a non-DEFAULT value into column "seq"|GENERATED ALWAYS/i);

  // Deleting a team: one transaction under the workspace row lock (public.delete_owned_team_workspace).
  const teamOwner = users.owner;
  const personal = (await createWorkspace(teamOwner, 'owner-personal')).id;
  await db.query('insert into public.users(user_id, default_workspace_id) values ($1,$2)', [teamOwner, personal]);
  const makeTeam = async (slug) => {
    const id = (await createWorkspace(teamOwner, slug)).id;
    await db.query(`insert into public.workspace_members(workspace_id,user_id,role) values ($1,$2,'owner'),($1,$3,'member')`, [id, teamOwner, users.normal]);
    await db.query(`insert into public.workspace_invites(workspace_id,role) values ($1,'member')`, [id]);
    await db.query(`insert into public.workspace_join_requests(workspace_id,requester_user_id) values ($1,$2)`, [id, users.disabled]);
    return id;
  };
  const childCounts = async (id) => ({
    members: Number((await one('select count(*)::int as n from public.workspace_members where workspace_id=$1', [id])).n),
    invites: Number((await one('select count(*)::int as n from public.workspace_invites where workspace_id=$1', [id])).n),
    requests: Number((await one('select count(*)::int as n from public.workspace_join_requests where workspace_id=$1', [id])).n),
    workspace: Number((await one('select count(*)::int as n from public.workspaces where id=$1', [id])).n),
  });
  const kept = { members: 2, invites: 1, requests: 1, workspace: 1 };
  const deleteTeam = async (id, user = teamOwner) => (await one('select public.delete_owned_team_workspace($1,$2) as outcome', [id, user])).outcome;

  for (const role of ['anon', 'authenticated']) {
    await db.exec(`set role ${role}`);
    await assert.rejects(db.query('select public.delete_owned_team_workspace($1,$2)', [personal, teamOwner]), /permission denied/);
    await db.exec('reset role');
  }
  await db.exec('set role service_role');
  assert.equal(await deleteTeam(personal), 'personal_workspace');
  assert.equal(await deleteTeam('10000000-0000-4000-8000-0000000000fe'), 'not_found');

  // Every team exists before one is restricted: an owner with a restricted workspace starts new ones restricted.
  const restrictedTeam = await makeTeam('restricted-team');
  const othersTeam = await makeTeam('others-team');
  const failingTeam = await makeTeam('failing-team');
  const team = await makeTeam('deletable-team');
  await db.query('select * from public.set_workspace_restriction($1,true,$2,$3)', [restrictedTeam, 'Review', staff]);
  assert.equal(await deleteTeam(restrictedTeam), 'workspace_restricted');
  assert.deepEqual(await childCounts(restrictedTeam), kept, 'a restricted team keeps its members, invites and join requests');

  assert.equal(await deleteTeam(othersTeam, users.normal), 'owner_required');
  assert.deepEqual(await childCounts(othersTeam), kept);

  await db.query('insert into public.wallets(workspace_id,balance_nanos,reserved_nanos) values ($1,0,20000000000)', [othersTeam]);
  assert.equal(await deleteTeam(othersTeam), 'workspace_has_outstanding_balance');
  await db.query('update public.wallets set balance_nanos=-1, reserved_nanos=0 where workspace_id=$1', [othersTeam]);
  assert.equal(await deleteTeam(othersTeam), 'workspace_has_outstanding_balance');
  assert.deepEqual(await childCounts(othersTeam), kept, 'an owing team is kept whole');

  // A failure part-way (here the workspace delete) rolls back every child delete with it.
  await db.exec('reset role');
  await db.exec(`create function public.test_fail_workspace_delete() returns trigger language plpgsql as $$ begin raise exception 'simulated failure'; end $$;
    create trigger test_fail_workspace_delete before delete on public.workspaces for each row when (old.slug = 'failing-team') execute function public.test_fail_workspace_delete();`);
  await db.exec('set role service_role');
  await assert.rejects(db.query('select public.delete_owned_team_workspace($1,$2)', [failingTeam, teamOwner]), /simulated failure/);
  assert.deepEqual(await childCounts(failingTeam), kept, 'nothing is deleted when the workspace delete fails');

  assert.equal(await deleteTeam(team), 'deleted');
  assert.deepEqual(await childCounts(team), { members: 0, invites: 0, requests: 0, workspace: 0 });
  await db.exec('reset role');

  console.log('Workspace restricted mode SQL: blocklist auto-restriction, inheritance, client lockout, staff RPCs, history order, gateway context refusal, publication, key writes allowed, invite and join request refusal, move refusal and atomic team delete passed.');
} finally {
  await db.close();
}
