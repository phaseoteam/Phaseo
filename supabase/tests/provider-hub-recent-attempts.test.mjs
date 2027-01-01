import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
const { PGlite } = await import(process.env.PGLITE_MODULE ?? "@electric-sql/pglite");
const db = new PGlite();
const sql = path => readFile(new URL("../" + path, import.meta.url), "utf8");
const report = async () => (await db.query(`
  select * from public.get_v2_provider_hub_recent_attempts(
    p_provider_slug => 'ours', p_model_slug => 'lab/model', p_as_of => '2026-04-20 12:00Z'
  ) order by service_tier
`)).rows;

try {
  await db.exec(`
    create role service_role; create role anon; create role authenticated;
    create table v2_models(model_slug text primary key, hidden boolean, status text, released_at timestamptz);
    insert into v2_models values ('lab/model',false,'active',null), ('other/model',false,'active',null);
    create table v2_model_provider_routes(provider_model_id text primary key, provider_slug text default 'ours',
      model_slug text default 'lab/model', access_scope text default 'public',
      phaseo_status text default 'enabled', routing_enabled boolean default true,
      status text default 'active', is_stealth boolean default false,
      provider_availability_status text default 'available', effective_from timestamptz, effective_to timestamptz);
    insert into v2_model_provider_routes(provider_model_id) values ('a'),('b'),('internal'),('stealth'),('peer'),('other'),('expired');
    update v2_model_provider_routes set access_scope = 'internal' where provider_model_id = 'internal';
    update v2_model_provider_routes set is_stealth = true where provider_model_id = 'stealth';
    update v2_model_provider_routes set provider_slug = 'peer' where provider_model_id = 'peer';
    update v2_model_provider_routes set model_slug = 'other/model' where provider_model_id = 'other';
    update v2_model_provider_routes set effective_to = '2026-04-20 12:00Z' where provider_model_id = 'expired';
    update v2_model_provider_routes set status = 'degraded', provider_availability_status = 'preview' where provider_model_id = 'b';
    create table v2_request_facts(request_event_id int primary key, service_tier_slug text,
      public_reporting_allowed boolean default true, byok boolean default false);
    create table v2_request_attempts(attempt_id uuid default gen_random_uuid(), request_event_id int,
      provider_model_id text, started_at timestamptz, attempt_number smallint, success boolean,
      safe_metadata jsonb default '{"key_source":"gateway"}');
    grant select on all tables in schema public to service_role;
    insert into v2_request_facts(request_event_id, service_tier_slug)
      select i, case when i between 11 and 19 then 'priority' when i % 2 = 0 then 'standard' end
      from generate_series(1,30) i;
    update v2_request_facts set byok = true where request_event_id = 20;
    update v2_request_facts set public_reporting_allowed = false where request_event_id = 21;
    insert into v2_request_attempts(request_event_id,provider_model_id,started_at,attempt_number,success)
      select i, case i when 22 then 'internal' when 23 then 'stealth' when 24 then 'peer'
        when 25 then 'other' when 26 then 'expired' else 'a' end,
        case i when 27 then '2026-04-20 12:00Z'::timestamptz when 28 then '2026-04-20 10:59:59Z'
          else '2026-04-20 11:00Z'::timestamptz + (i-1)*interval '1 second' end,
        case when i <= 6 then 1 else 2 end, i % 2 = 0
      from generate_series(1,30) i;
    update v2_request_attempts set safe_metadata = '{}' where request_event_id = 29;
    update v2_request_attempts set safe_metadata = '{"key_source":"byok"}' where request_event_id = 30;
  `);
  const migration = await sql("migrations/20261224004600_provider_hub_recent_attempts.sql");
  assert.equal(migration, await sql("schemas/public/functions/get_v2_provider_hub_recent_attempts.sql"));
  await db.exec(migration);
  for (const role of ["anon", "authenticated"]) {
    await db.exec("set role " + role);
    await assert.rejects(report, /permission denied for function/);
    await db.exec("reset role");
  }
  await db.exec("set role service_role");
  assert.deepEqual(await report(), [
    { service_tier: "standard", first_attempts: 6, first_successes: 3, retries: 4, retry_successes: 2 },
  ]);
  // 490 new attempts leave room for nine priority attempts and only one old standard attempt.
  await db.exec(`
    reset role;
    insert into v2_request_facts(request_event_id, service_tier_slug) select i, 'flex' from generate_series(31,520) i;
    insert into v2_request_attempts(request_event_id,provider_model_id,started_at,attempt_number,success)
      select i,'b','2026-04-20 11:55Z',1,true from generate_series(31,520) i;
  `);
  assert.deepEqual(await report(), [
    { service_tier: "flex", first_attempts: 490, first_successes: 490, retries: 0, retry_successes: 0 },
  ]);
  await db.exec("update v2_models set hidden = true");
  assert.deepEqual(await report(), []);
  await db.exec(`
    update v2_models set hidden = false;
    insert into v2_model_provider_routes(provider_model_id) select i::text from generate_series(1,49) i;
  `);
  assert.deepEqual(await report(), []);
} finally {
  await db.close();
}
