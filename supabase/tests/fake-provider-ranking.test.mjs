import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
const { PGlite } = await import(process.env.PGLITE_MODULE ?? "@electric-sql/pglite");
const db = new PGlite();
const sql = path => readFile(new URL("../" + path, import.meta.url), "utf8");

try {
  await db.exec(`
    create role service_role; create role anon; create role authenticated;
    create table v2_models(model_slug text, hidden boolean, status text, released_at timestamptz);
    insert into v2_models values ('lab/model',false,'active',null);
    create table v2_model_provider_routes(provider_model_id text, provider_slug text,
      model_slug text default 'lab/model', access_scope text default 'public',
      phaseo_status text default 'enabled', routing_enabled boolean default true,
      status text default 'active', is_stealth boolean default false,
      provider_availability_status text default 'available', effective_from timestamptz, effective_to timestamptz);
    insert into v2_model_provider_routes(provider_model_id,provider_slug) values ('a','fake-provider'),('b','normal');
    create table v2_request_facts(public_reporting_allowed boolean, routed_model_slug text, requested_model_slug text, provider_model_id text);
    insert into v2_request_facts values (true,'lab/model',null,'a'),(true,'lab/model',null,'b'),(false,'lab/model',null,'b');
    create table v2_public_usage_daily(model_slug text, provider_model_id text, requests int);
    insert into v2_public_usage_daily values ('lab/model','a',999), ('lab/model','b',1);
  `);
  const migration = await sql("migrations/20261224001200_exclude_fake_provider_from_public_reporting.sql");
  assert.ok(migration.includes(await sql("schemas/public/functions/public_reporting_route_is_visible.sql")));
  await db.exec(migration);
  for (const view of ["reporting_request_facts", "reporting_usage_daily"]) {
    await db.exec(await sql("schemas/public/views/" + view + ".sql"));
    assert.deepEqual((await db.query("select provider_model_id from " + view)).rows, [{provider_model_id:"b"}]);
  }
  assert.deepEqual((await db.query(`select public_reporting_route_is_visible('lab/model',null,'fake-provider') as visible,
    (select sum(requests)::int from reporting_usage_daily) as requests`)).rows, [{visible:false, requests:1}]);
  await db.exec("delete from v2_model_provider_routes where provider_slug = 'normal'");
  assert.equal((await db.query("select public_reporting_route_is_visible('lab/model') as visible")).rows[0].visible, false);
} finally {
  await db.close();
}
