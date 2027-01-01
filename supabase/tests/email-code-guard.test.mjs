// Guess limits for sign-up confirmation codes (public.email_code_guard).
// Run: node supabase/tests/email-code-guard.test.mjs
// (set PGLITE_MODULE to a pglite dist/index.js file URL when it is not installed here).
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const { PGlite } = await import(process.env.PGLITE_MODULE ?? '@electric-sql/pglite');

const migration = await readFile(new URL('../migrations/20261208120000_email_code_guard.sql', import.meta.url), 'utf8');
const schema = (path) => readFile(new URL(`../schemas/${path}`, import.meta.url), 'utf8').then((text) => text.replace(/\r\n/g, '\n').trimEnd());

// The migration carries every declarative definition it adds, verbatim, and the manifest lists them.
const paths = ['private/tables/email_code_attempts.sql', 'public/functions/email_code_guard.sql'];
for (const path of paths) assert.ok(migration.replace(/\r\n/g, '\n').includes(await schema(path)), `migration includes ${path}`);
const manifest = JSON.parse(await readFile(new URL('../schemas/.pgdelta-export.json', import.meta.url), 'utf8'));
for (const list of ['loadOrder', 'files']) for (const path of paths) assert.ok(manifest[list].includes(path), `manifest ${list} lists ${path}`);
assert.doesNotMatch(migration.replace(/\$function\$[\s\S]*?\$function\$/g, ''), /\b(DROP|TRUNCATE|DELETE FROM)\b/i);

const db = new PGlite();
const guard = async (email, event) => (await db.query('select public.email_code_guard($1, $2) as r', [email, event])).rows[0].r;
const row = async (email) => (await db.query('select code_failures, day_failures from private.email_code_attempts where email = $1', [email])).rows[0];

try {
  await db.exec(`
    create role anon; create role authenticated; create role service_role;
    create schema if not exists private;
  `);
  await db.exec(migration);

  const email = 'Someone@Example.com';
  assert.equal(await guard(email, 'check'), 'ok', 'a new address may try');

  // Five tries per code, each reserved before the check; the sixth is refused and not counted.
  for (let i = 1; i <= 5; i++) assert.equal(await guard(email, 'attempt'), 'ok', `try ${i}`);
  assert.equal(await guard(email, 'attempt'), 'too_many');
  assert.equal(await guard(email, 'check'), 'too_many', 'no more checks on this code');
  assert.deepEqual(await row('someone@example.com'), { code_failures: 5, day_failures: 5 }, 'stored lower-cased, refused tries not counted');

  // A burst of simultaneous tries can't get past the limit: each is reserved in one statement.
  const burst = 'burst@example.com';
  const results = await Promise.all(Array.from({ length: 100 }, () => guard(burst, 'attempt')));
  assert.equal(results.filter((r) => r === 'ok').length, 5, 'only 5 of 100 simultaneous tries go ahead');
  assert.deepEqual(await row(burst), { code_failures: 5, day_failures: 5 });

  // A new code restarts the per-code count but not the daily one.
  assert.equal(await guard(email, 'reset'), 'ok');
  assert.equal(await guard(email, 'check'), 'ok');
  assert.deepEqual(await row('someone@example.com'), { code_failures: 0, day_failures: 5 });

  // Twenty tries in a day stop the address until tomorrow, even after new codes.
  for (let sent = 0; sent < 3; sent++) {
    for (let i = 0; i < 5; i++) await guard(email, 'attempt');
    await guard(email, 'reset');
  }
  assert.equal(await guard(email, 'check'), 'daily_limit');
  assert.equal(await guard(email, 'attempt'), 'daily_limit');
  assert.equal(await guard(email, 'reset'), 'daily_limit', 'a new code does not lift the daily limit');
  assert.deepEqual(await row('someone@example.com'), { code_failures: 0, day_failures: 20 }, 'refused tries not counted');

  // A new UTC day starts the daily count again.
  await db.exec(`update private.email_code_attempts set day_start = day_start - 1`);
  assert.equal(await guard(email, 'check'), 'ok', 'yesterday does not count');
  assert.equal(await guard(email, 'attempt'), 'ok');
  assert.deepEqual(await row('someone@example.com'), { code_failures: 1, day_failures: 1 });

  // Confirming resets the address.
  assert.equal(await guard(email, 'success'), 'ok');
  assert.deepEqual(await row('someone@example.com'), { code_failures: 0, day_failures: 0 });

  // Bad input is refused.
  await assert.rejects(guard('not-an-email', 'check'), /invalid_email/);
  await assert.rejects(guard(email, 'whatever'), /invalid_event/);

  // Only the service role (and postgres) may call it.
  const grants = (await db.query(`
    select grantee from information_schema.routine_privileges
    where routine_schema = 'public' and routine_name = 'email_code_guard' order by grantee`)).rows.map((r) => r.grantee);
  assert.ok(grants.includes('service_role'));
  assert.ok(!grants.includes('anon') && !grants.includes('authenticated') && !grants.includes('PUBLIC'));

  console.log('email-code-guard: ok');
} finally {
  await db.close();
}
