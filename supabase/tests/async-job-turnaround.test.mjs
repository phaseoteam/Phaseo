// get_v2_model_provider_async_turnaround: P50/P90 time to result of completed async jobs per
// provider and async tier, the share finished inside the window (cancelled jobs excluded), nulls
// below the minimum job count, and the model visibility guard. The migration carries the
// declarative table and function verbatim.
// Run with PGLITE_MODULE pointing to an externally installed PGlite module.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
const { PGlite } = await import(process.env.PGLITE_MODULE ?? '@electric-sql/pglite');
const read = path => readFile(new URL(path, import.meta.url), 'utf8');

const migration = await read('../migrations/20261210113300_v2_async_job_facts.sql');
const table = await read('../schemas/public/tables/v2_async_job_facts.sql');
const fn = await read('../schemas/public/functions/get_v2_model_provider_async_turnaround.sql');
assert.ok(migration.includes(table), 'migration carries the declarative table');
assert.ok(migration.includes(fn), 'migration carries the declarative function');

const W = '00000000-0000-4000-8000-000000000001';
const db = new PGlite();
await db.exec(`
  do $$ begin
    if not exists (select 1 from pg_roles where rolname = 'anon') then create role anon; end if;
    if not exists (select 1 from pg_roles where rolname = 'authenticated') then create role authenticated; end if;
    if not exists (select 1 from pg_roles where rolname = 'service_role') then create role service_role; end if;
  end $$;
  create table public.workspaces (id uuid primary key);
  insert into public.workspaces values ('${W}');
  create table public.v2_models (model_slug text primary key, hidden boolean not null default false, status text not null default 'active');
  insert into public.v2_models values ('openai/gpt-6.2-sol', false, 'active'), ('openai/hidden', true, 'active'), ('openai/off', false, 'disabled');
`);
await db.exec(migration);

let n = 0;
async function fact({ model = 'openai/gpt-6.2-sol', provider = 'openai', tier = 'background_2h', outcome = 'completed', turnaround = 60_000, within = true, agoHours = 1 } = {}) {
  n += 1;
  await db.query(`insert into public.v2_async_job_facts
    (workspace_id, kind, internal_id, provider_slug, model_slug, async_tier, outcome, submitted_at, observed_completed_at, turnaround_ms, window_ms, within_window)
    values ($1::uuid, $2::text, $3::text, $4::text, $5::text, $6::text, $7::text,
      now() - make_interval(hours => $8::integer) - interval '1 hour', now() - make_interval(hours => $8::integer),
      $9::bigint, $10::bigint, $11::boolean)`,
    [W, tier === 'batch' ? 'batch' : 'response', `job_${n}`, provider, model, tier, outcome, agoHours, turnaround,
      tier === 'background_soonest' ? null : 7_200_000, tier === 'background_soonest' ? null : within]);
}

// openai / background_2h: 10 completed (1..10 min, two of them late), 2 failed, 3 cancelled, 1 expired.
for (let minute = 1; minute <= 10; minute += 1) await fact({ turnaround: minute * 60_000, within: minute <= 8 });
await fact({ outcome: 'failed', turnaround: null, within: false });
await fact({ outcome: 'failed', turnaround: null, within: false });
for (let i = 0; i < 3; i += 1) await fact({ outcome: 'cancelled', turnaround: 1_000, within: false });
await fact({ outcome: 'expired', turnaround: null, within: false });
// Outside the window, another model, and a small soonest group.
await fact({ agoHours: 24 * 10, turnaround: 999_999_999 });
await fact({ model: 'openai/other', turnaround: 999_999_999 });
await fact({ tier: 'background_soonest', turnaround: 5_000 });
await fact({ tier: 'background_soonest', turnaround: 7_000 });

const rows = async (model, days = 7, minJobs = 20) => (await db.query(
  'select * from public.get_v2_model_provider_async_turnaround($1::text, $2::integer, $3::integer)', [model, days, minJobs])).rows;

{
  const result = await rows('openai/gpt-6.2-sol', 7, 5);
  assert.equal(result.length, 2);
  const twoHour = result.find(row => row.async_tier === 'background_2h');
  assert.equal(Number(twoHour.jobs), 16, 'all jobs inside the window are counted');
  assert.equal(Number(twoHour.completed_jobs), 10);
  assert.equal(Number(twoHour.p50_turnaround_ms), 330_000, 'p50 of 1..10 minutes, completed only');
  assert.equal(Number(twoHour.p90_turnaround_ms), 546_000, 'p90 of 1..10 minutes, completed only');
  // 8 within of 13 non-cancelled (10 completed + 2 failed + 1 expired); the 3 cancelled are left out.
  assert.equal(Number(twoHour.within_window_pct), 61.54);
  assert.ok(twoHour.last_completed_at instanceof Date);
  assert.equal(twoHour.provider_id, 'openai');

  const soonest = result.find(row => row.async_tier === 'background_soonest');
  assert.equal(Number(soonest.jobs), 2);
  assert.equal(soonest.p50_turnaround_ms, null, 'below the minimum job count');
  assert.equal(soonest.within_window_pct, null);
}
{
  // Default minimum (20): counts are still returned, measurements are not.
  const twoHour = (await rows('openai/gpt-6.2-sol')).find(row => row.async_tier === 'background_2h');
  assert.equal(Number(twoHour.jobs), 16);
  assert.equal(twoHour.p50_turnaround_ms, null);
  assert.equal(twoHour.p90_turnaround_ms, null);
  assert.equal(twoHour.within_window_pct, null);
}
{
  // A soonest group with enough jobs has percentiles but no window share.
  const soonest = (await rows('openai/gpt-6.2-sol', 7, 1)).find(row => row.async_tier === 'background_soonest');
  assert.equal(Number(soonest.p50_turnaround_ms), 6_000);
  assert.equal(soonest.within_window_pct, null);
}
{
  // The 90-day clamp brings the old fact in; a 0-day window is clamped to 1.
  const wide = (await rows('openai/gpt-6.2-sol', 365, 1)).find(row => row.async_tier === 'background_2h');
  assert.equal(Number(wide.jobs), 17);
  const narrow = (await rows('openai/gpt-6.2-sol', 0, 1)).find(row => row.async_tier === 'background_2h');
  assert.equal(Number(narrow.jobs), 16);
}
{
  // Hidden or disabled models return nothing; the slug is trimmed and lower-cased.
  await fact({ model: 'openai/hidden' });
  await fact({ model: 'openai/off' });
  assert.deepEqual(await rows('openai/hidden', 7, 1), []);
  assert.deepEqual(await rows('openai/off', 7, 1), []);
  assert.equal((await rows('  OpenAI/GPT-6.2-Sol ', 7, 1)).length, 2);
}
{
  // One fact per job: a second write for the same job is a conflict.
  await assert.rejects(db.query(`insert into public.v2_async_job_facts
    (workspace_id, kind, internal_id, provider_slug, async_tier, outcome, submitted_at, observed_completed_at)
    values ($1::uuid, 'response', 'job_1', 'openai', 'background_2h', 'completed', now(), now())`, [W]));
  await assert.rejects(db.query(`insert into public.v2_async_job_facts
    (workspace_id, kind, internal_id, provider_slug, async_tier, outcome, submitted_at, observed_completed_at)
    values ($1::uuid, 'response', 'job_new', 'openai', 'background_1h', 'completed', now(), now())`, [W]), /async_tier_check/);
}
await db.close();
console.log('async-job-turnaround: ok');
