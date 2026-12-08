// Sign-up passes and the before-user-created auth hook.
// Run: node supabase/tests/signup-intent-hook.test.mjs
// (set PGLITE_MODULE to a pglite dist/index.js file URL when it is not installed here).
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const { PGlite } = await import(process.env.PGLITE_MODULE ?? '@electric-sql/pglite');

const migration = await readFile(new URL('../migrations/20261208130000_signup_intent_hook.sql', import.meta.url), 'utf8');
const schema = (path) => readFile(new URL(`../schemas/${path}`, import.meta.url), 'utf8').then((text) => text.replace(/\r\n/g, '\n').trimEnd());

// The migration carries every declarative definition it adds, verbatim, and the manifest lists them.
const paths = [
  'private/tables/signup_intents.sql',
  'public/functions/issue_signup_intent.sql',
  'public/functions/hook_before_user_created.sql',
];
for (const path of paths) assert.ok(migration.replace(/\r\n/g, '\n').includes(await schema(path)), `migration includes ${path}`);
const manifest = JSON.parse(await readFile(new URL('../schemas/.pgdelta-export.json', import.meta.url), 'utf8'));
for (const list of ['loadOrder', 'files']) for (const path of paths) assert.ok(manifest[list].includes(path), `manifest ${list} lists ${path}`);
assert.doesNotMatch(migration.replace(/\$function\$[\s\S]*?\$function\$/g, ''), /\b(DROP|TRUNCATE|DELETE FROM)\b/i);

const db = new PGlite();
const one = async (sql, params = []) => (await db.query(sql, params)).rows[0];
const hook = async (user) => (await one('select public.hook_before_user_created($1::jsonb) as r', [JSON.stringify({ metadata: { name: 'before-user-created' }, user })])).r;
const emailUser = (email, extra = {}) => ({ email, app_metadata: { provider: 'email', providers: ['email'] }, is_anonymous: false, ...extra });

try {
  await db.exec(`
    create role anon; create role authenticated; create role service_role; create role supabase_auth_admin;
    create schema if not exists private;
    grant usage on schema public to anon, authenticated, service_role, supabase_auth_admin;
    create table public.signup_domain_blocklist (domain text primary key, enabled boolean not null default true);
  `);
  await db.exec(await schema('private/functions/blocked_signup_domain.sql'));
  await db.exec(`insert into public.signup_domain_blocklist(domain) values ('mailinator.com')`);
  await db.exec(migration);

  // No pass: a direct Auth API sign-up is refused.
  assert.deepEqual(await hook(emailUser('someone@example.com')), { error: { http_code: 403, message: 'Create your account at https://phaseo.app/sign-up.' } });

  // A pass lets exactly one sign-up through, matching the address case-insensitively.
  const expires = (await one(`select public.issue_signup_intent(' Someone@Example.com ') as e`)).e;
  assert.ok(new Date(expires).getTime() > Date.now(), 'pass expires in the future');
  assert.deepEqual(await hook(emailUser('SOMEONE@example.com')), {});
  assert.ok((await one(`select used_at from private.signup_intents where email = 'someone@example.com'`)).used_at, 'pass is used up');
  assert.equal((await hook(emailUser('someone@example.com'))).error.http_code, 403, 'a used pass does not work twice');

  // Issuing again renews it; an expired pass is refused.
  await db.exec(`select public.issue_signup_intent('someone@example.com')`);
  await db.exec(`update private.signup_intents set expires_at = now() - interval '1 second' where email = 'someone@example.com'`);
  assert.equal((await hook(emailUser('someone@example.com'))).error.http_code, 403, 'expired pass');

  // Blocklisted domains are refused on every provider, even with a pass.
  await db.exec(`select public.issue_signup_intent('bot@mailinator.com')`);
  assert.equal((await hook(emailUser('bot@mailinator.com'))).error.message, 'Sign-ups from this email domain are not allowed.');
  assert.equal((await hook({ email: 'x@sub.mailinator.com', app_metadata: { provider: 'google' }, is_anonymous: false })).error.http_code, 403);

  // OAuth and SSO sign-ups need no pass; anonymous sign-ins are refused.
  assert.deepEqual(await hook({ email: 'person@gmail.com', app_metadata: { provider: 'google', providers: ['google'] }, is_anonymous: false }), {});
  assert.deepEqual(await hook({ email: 'person@corp.example', app_metadata: { provider: 'sso:abc', providers: ['sso:abc'] }, is_anonymous: false }), {});
  assert.equal((await hook({ email: '', app_metadata: { provider: 'anonymous' }, is_anonymous: true })).error.http_code, 403);

  // Bad input to the pass function.
  await assert.rejects(db.exec(`select public.issue_signup_intent('not-an-email')`), /invalid_email/);
  await assert.rejects(db.exec(`select public.issue_signup_intent(null)`), /invalid_email/);

  // Grants: only the service role issues passes; only Supabase Auth runs the hook.
  const can = async (role, fn) => (await one(`select has_function_privilege($1, $2, 'EXECUTE') as ok`, [role, fn])).ok;
  for (const role of ['anon', 'authenticated']) {
    assert.equal(await can(role, 'public.issue_signup_intent(text)'), false, `${role} cannot issue passes`);
    assert.equal(await can(role, 'public.hook_before_user_created(jsonb)'), false, `${role} cannot run the hook`);
  }
  assert.equal(await can('service_role', 'public.issue_signup_intent(text)'), true);
  assert.equal(await can('service_role', 'public.hook_before_user_created(jsonb)'), false);
  assert.equal(await can('supabase_auth_admin', 'public.hook_before_user_created(jsonb)'), true);
  assert.equal((await one(`select relrowsecurity from pg_class where oid = 'private.signup_intents'::regclass`)).relrowsecurity, true);

  console.log('signup-intent-hook: ok');
} finally {
  await db.close();
}
