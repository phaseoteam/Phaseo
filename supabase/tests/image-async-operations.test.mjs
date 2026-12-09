// Standalone PostgreSQL regression test for asynchronous image jobs: gateway_async_operations
// accepts kind 'image', and gateway_set_async_operation_status records image job lifecycles
// with the same monotonic transitions as video and batch.
// Install @electric-sql/pglite@0.5.8 in a temporary directory and set PGLITE_MODULE to its
// dist/index.js file URL. Run: node supabase/tests/image-async-operations.test.mjs
import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
const { PGlite } = await import(process.env.PGLITE_MODULE ?? '@electric-sql/pglite');

const read = (path) => readFile(new URL(path, import.meta.url), 'utf8');
const normalize = (sql) => sql.replace(/\r\n/g, '\n').trim();
const migrationName = (await readdir(new URL('../migrations/', import.meta.url))).find((name) => name.endsWith('_add_image_kind_gateway_async_operations.sql'));
assert(migrationName, 'the migration exists');
const migration = normalize(await read(`../migrations/${migrationName}`));
const functionSchema = normalize(await read('../schemas/public/functions/gateway_set_async_operation_status.sql'));
const functionBody = functionSchema.slice(0, functionSchema.indexOf('$function$;') + '$function$;'.length);
assert(migration.includes(functionBody), 'the migration creates the function exactly as the schema file defines it');
const tableSchema = normalize(await read('../schemas/public/tables/gateway_async_operations.sql'));
assert.match(tableSchema, /gateway_async_operations_kind_check" CHECK \(\(kind = ANY \(ARRAY\['video'::text, 'batch'::text, 'music'::text, 'image'::text\]\)\)\)/);

const db = new PGlite();
await db.exec(`
  create table public.gateway_async_operations (
    workspace_id uuid not null,
    kind text not null,
    internal_id text not null,
    status text,
    meta jsonb not null default '{}'::jsonb,
    next_reconcile_at timestamptz,
    updated_at timestamptz not null default now(),
    constraint gateway_async_operations_kind_check check ((kind = any (array['video'::text, 'batch'::text, 'music'::text]))),
    unique (workspace_id, kind, internal_id)
  );
`);
await db.exec(migration);

const workspace = '11111111-1111-4111-8111-111111111111';
await db.query(`insert into public.gateway_async_operations (workspace_id, kind, internal_id, status, meta) values ($1, 'image', 'imgjob_1', 'queued', '{"model":"m"}')`, [workspace]);
await assert.rejects(
  db.query(`insert into public.gateway_async_operations (workspace_id, kind, internal_id) values ($1, 'sound', 'x')`, [workspace]),
  /gateway_async_operations_kind_check/,
);

const setStatus = (status, patch) => db.query(
  `select public.gateway_set_async_operation_status($1, 'image', 'imgjob_1', $2, $3::jsonb)`,
  [workspace, status, JSON.stringify(patch)],
);
const row = async () => (await db.query(`select status, meta from public.gateway_async_operations where internal_id = 'imgjob_1'`)).rows[0];

await setStatus('in_progress', { attempts: 1 });
assert.deepEqual(await row(), { status: 'in_progress', meta: { model: 'm', attempts: 1 } });
await setStatus('queued', { attempts: 2 });
assert.equal((await row()).status, 'in_progress', 'a job never moves back to queued');
await setStatus('completed', { cost: { total_nanos: 1 } });
await setStatus('failed', { error: { code: 'late' } });
const final = await row();
assert.equal(final.status, 'completed', 'a finished job keeps its terminal status');
assert.deepEqual(final.meta.cost, { total_nanos: 1 });
await assert.rejects(
  db.query(`select public.gateway_set_async_operation_status($1, 'sound', 'x', 'queued', '{}'::jsonb)`, [workspace]),
  /invalid async operation kind/,
);
console.log('image async operations: ok');
