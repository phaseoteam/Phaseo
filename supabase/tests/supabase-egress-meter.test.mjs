// Egress measurement totals (public.record_supabase_egress, private.supabase_egress_meter).
// Run: node supabase/tests/supabase-egress-meter.test.mjs
// (set PGLITE_MODULE to a pglite dist/index.js file URL when it is not installed here).
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const { PGlite } = await import(process.env.PGLITE_MODULE ?? '@electric-sql/pglite');

const migration = await readFile(new URL('../migrations/20261211100944_supabase_egress_meter.sql', import.meta.url), 'utf8');
const schema = (path) => readFile(new URL(`../schemas/${path}`, import.meta.url), 'utf8').then((text) => text.replace(/\r\n/g, '\n').trimEnd());
const paths = ['private/tables/supabase_egress_meter.sql', 'public/functions/record_supabase_egress.sql'];
for (const path of paths) assert.ok(migration.replace(/\r\n/g, '\n').includes(await schema(path)), `migration includes ${path}`);
const manifest = JSON.parse(await readFile(new URL('../schemas/.pgdelta-export.json', import.meta.url), 'utf8'));
for (const list of ['loadOrder', 'files']) for (const path of paths) assert.ok(manifest[list].includes(path), `manifest ${list} lists ${path}`);
assert.doesNotMatch(migration.replace(/\$function\$[\s\S]*?\$function\$/g, ''), /\b(DROP|TRUNCATE|DELETE FROM)\b/i);

const db = new PGlite();
try {
  await db.exec('create role anon; create role authenticated; create role service_role; create schema if not exists private;');
  await db.exec(migration);
  const record = (worker, rows) => db.query('select public.record_supabase_egress($1, $2::jsonb)', [worker, JSON.stringify(rows)]);

  await record('web-api', [
    { route: 'GET /a', target: 'rpc/x', method: 'POST', calls: 2, bytes: 1000 },
    { route: 'GET /a', target: 'rpc/x', method: 'POST', calls: 1, bytes: 500 },
    { route: 'GET /b', target: 'v2_models', method: 'GET', calls: 1, bytes: -5 },
  ]);
  await record('web-api', [{ route: 'GET /a', target: 'rpc/x', method: 'POST', calls: 1, bytes: 100 }]);
  await record('gateway', 'not an array');

  const rows = (await db.query('select worker, route, target, method, calls::int, bytes::int from private.supabase_egress_meter order by route')).rows;
  assert.deepEqual(rows, [
    { worker: 'web-api', route: 'GET /a', target: 'rpc/x', method: 'POST', calls: 4, bytes: 1600 },
    { worker: 'web-api', route: 'GET /b', target: 'v2_models', method: 'GET', calls: 1, bytes: 0 },
  ]);
  const grants = (await db.query(`select grantee from information_schema.routine_privileges
    where routine_schema = 'public' and routine_name = 'record_supabase_egress'`)).rows.map((row) => row.grantee);
  assert.ok(grants.includes('service_role'));
  for (const role of ['anon', 'authenticated', 'PUBLIC']) assert.ok(!grants.includes(role), `${role} may not call it`);
  console.log('supabase-egress-meter: ok');
} finally {
  await db.close();
}
