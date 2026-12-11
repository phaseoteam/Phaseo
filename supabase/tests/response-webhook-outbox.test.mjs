// The async webhook outbox trigger enqueues background-response events (kind 'response') like
// video and batch: status_changed on every change, completed for completed or incomplete, failed,
// cancelled; never created or expired. Video and batch keep their events.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
const { PGlite } = await import(process.env.PGLITE_MODULE ?? '@electric-sql/pglite');
const read = path => readFile(new URL(path, import.meta.url), 'utf8');

const W = '00000000-0000-4000-8000-000000000099';

async function fixture(functionSource) {
  const db = new PGlite();
  await db.exec(`
    do $$ begin
      if not exists (select 1 from pg_roles where rolname = 'anon') then create role anon; end if;
      if not exists (select 1 from pg_roles where rolname = 'authenticated') then create role authenticated; end if;
      if not exists (select 1 from pg_roles where rolname = 'service_role') then create role service_role; end if;
    end $$;
    create table public.gateway_async_operations (
      workspace_id uuid not null, kind text not null, internal_id text not null,
      status text, meta jsonb not null default '{}'::jsonb,
      primary key (workspace_id, kind, internal_id)
    );`);
  const table = await read('../schemas/public/tables/gateway_async_webhook_deliveries.sql');
  await db.exec(table.slice(0, table.indexOf(');') + 2));
  await db.exec(await read('../schemas/public/functions/enqueue_gateway_async_webhook_delivery.sql'));
  await db.exec(await read(functionSource));
  await db.exec(`create trigger gateway_async_operation_video_webhook_outbox
    after insert or update of status on public.gateway_async_operations
    for each row execute function public.gateway_async_operation_video_webhook_outbox();`);
  return db;
}

async function run(db, kind, statuses, meta = '{"webhook":{"endpointId":"we_1","events":[]}}') {
  await db.query('insert into public.gateway_async_operations(workspace_id, kind, internal_id, status, meta) values ($1, $2, $3, $4, $5::jsonb)',
    [W, kind, `${kind}-1`, statuses[0], meta]);
  for (const status of statuses.slice(1)) {
    await db.query('update public.gateway_async_operations set status = $1 where workspace_id = $2 and kind = $3 and internal_id = $4',
      [status, W, kind, `${kind}-1`]);
  }
  const rows = await db.query(`select delivery_key, event_type, phase, previous_status, current_status
    from public.gateway_async_webhook_deliveries where kind = $1 order by delivery_key`, [kind]);
  return rows.rows;
}

for (const source of [
  '../migrations/20261211113200_response_webhook_outbox.sql',
  '../schemas/public/functions/gateway_async_operation_video_webhook_outbox.sql',
]) {
  {
    const db = await fixture(source);
    const rows = await run(db, 'response', ['queued', 'in_progress', 'in_progress', 'completed', 'completed']);
    assert.deepEqual(rows.map(row => row.delivery_key), [
      'response.completed',
      'response.status_changed:in_progress:completed',
      'response.status_changed:queued:in_progress',
    ], source);
    const completed = rows.find(row => row.delivery_key === 'response.completed');
    assert.deepEqual(completed, { delivery_key: 'response.completed', event_type: 'response.completed', phase: 'completed', previous_status: 'in_progress', current_status: 'completed' });
  }
  {
    const db = await fixture(source);
    const rows = await run(db, 'response', ['queued', 'incomplete']);
    assert.deepEqual(rows.map(row => [row.delivery_key, row.phase, row.current_status]), [
      ['response.completed', 'completed', 'incomplete'],
      ['response.status_changed:queued:incomplete', 'status_changed', 'incomplete'],
    ], source);
  }
  for (const [status, event] of [['failed', 'response.failed'], ['cancelled', 'response.cancelled'], ['canceled', 'response.cancelled']]) {
    const db = await fixture(source);
    const rows = await run(db, 'response', ['in_progress', status]);
    assert.ok(rows.some(row => row.delivery_key === event && row.event_type === event), `${source} ${status}`);
    assert.equal(rows.length, 2);
  }
  {
    // A response has no expired event, and a job without a webhook enqueues nothing.
    const db = await fixture(source);
    assert.deepEqual((await run(db, 'response', ['queued', 'expired'])).map(row => row.delivery_key), ['response.status_changed:queued:expired']);
    const bare = await fixture(source);
    assert.deepEqual(await run(bare, 'response', ['queued', 'completed'], '{}'), []);
  }
  for (const kind of ['video', 'batch']) {
    const db = await fixture(source);
    const rows = await run(db, kind, ['queued', 'expired']);
    assert.deepEqual(rows.map(row => row.delivery_key), [`${kind}.created`, `${kind}.expired`, `${kind}.status_changed:queued:expired`], source);
  }
  {
    const db = await fixture(source);
    assert.deepEqual((await run(db, 'music', ['queued', 'completed'])), []);
  }
}
console.log('response-webhook-outbox: ok');
