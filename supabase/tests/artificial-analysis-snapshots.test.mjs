import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
const { PGlite } = await import(process.env.PGLITE_MODULE ?? '@electric-sql/pglite');
const db = new PGlite();
const read = path => readFile(new URL(path, import.meta.url), 'utf8');
const id = n => `10000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const prefixes = ['aa-intelligence-index', 'aa-coding-index', 'aa-agentic-index', 'aa-intelligence-index-cost'];
const snapshot = (n, major = 4) => ({
  snapshot_id: id(n), major_version: major, methodology_version: `${major}.3.2`,
  fetched_at: `2026-10-${String(n).padStart(2, '0')}T00:00:00Z`,
  benchmarks: prefixes.map(prefix => ({ benchmark_id: `${prefix}-v${major}`, name: prefix, total_models: 3, ascending_order: true })),
  results: [0, 1].map(i => ({ result_id: id(100 + n * 10 + i), model_slug: 'lab/one', benchmark_id: `${prefixes[0]}-v${major}`,
    score: String(40 + i), score_numeric: 40 + i, result_key: `one:${major}:${i}`,
    other_info: `Artificial Analysis ID source-${i}; Intelligence Index v${major}.3.2` })),
  model_slugs: ['lab/one'], source_owners: { 'source-0': 'lab/one', 'source-1': 'lab/one' },
});
const publish = payload => db.query('select public.publish_artificial_analysis_snapshot($1::jsonb) as id', [JSON.stringify(payload)]);
const count = async table => Number((await db.query(`select count(*) as count from public.${table}`)).rows[0].count);
const rejects = async (promise, pattern) => assert.match((await promise.then(() => { throw Error('Expected rejection'); }, error => error)).message, pattern);
try {
  await db.exec('create role anon; create role authenticated; create role service_role bypassrls; grant usage on schema public to anon, authenticated, service_role; create table public.v2_models(model_slug text primary key, hidden boolean not null default false);');
  // v2_benchmarks and v2_benchmark_results reference v2_benchmark_sources, so it is created first.
  for (const name of ['v2_benchmark_sources', 'v2_benchmarks', 'v2_benchmark_results']) {
    const sql = await read(`../schemas/public/tables/${name}.sql`);
    await db.exec(sql.slice(0, sql.indexOf('\n);') + 3));
    await db.exec(`grant select, insert, update on public.${name} to service_role;`);
  }
  await db.exec('grant select on public.v2_models to service_role;');
  await db.exec(await read('../schemas/public/tables/artificial_analysis_snapshots.sql'));
  await db.exec(await read('../schemas/public/functions/publish_artificial_analysis_snapshot.sql'));
  await db.exec(await read('../schemas/public/functions/get_artificial_analysis_coverage.sql'));
  await db.exec("insert into public.v2_models values ('lab/one', false), ('lab/unmatched', false), ('lab/hidden', true);");
  await db.exec("alter table public.v2_models add column name text default 'Model', add column lab_slug text default 'lab'; create table public.v2_labs(lab_slug text primary key,name text); grant select on public.v2_labs to service_role;");
  await db.exec(await read('../schemas/public/functions/get_public_intelligence_index.sql'));
  const functionState = async () => (await db.query(`select proname, prosrc, proconfig, prosecdef, provolatile from pg_proc
    where proname in ('publish_artificial_analysis_snapshot','get_public_intelligence_index') order by proname`)).rows
    .map(row => ({ ...row, prosrc: row.prosrc.replaceAll('\r\n', '\n') }));
  const expectedFunctions = await functionState();
  const guardName = (await readdir(new URL('../migrations/', import.meta.url))).find(name => name.endsWith('_artificial_analysis_publication_guards.sql'));
  await db.exec(`begin; ${await read(`../migrations/${guardName}`)} commit;`);
  const capabilityMigration = (await readdir(new URL('../migrations/', import.meta.url))).find(name => name.endsWith('_publish_aa_capability_indexes.sql'));
  await db.exec(await read(`../migrations/${capabilityMigration}`));
  assert.deepEqual(await functionState(), expectedFunctions, 'generated guard migration matches authored function bodies and security settings');
  await db.exec(`insert into public.v2_benchmarks(benchmark_id,name) values ('aa-intelligence-index-v4','Current'),('aa-intelligence-index-v5','Future');
    insert into public.v2_benchmark_results(result_id,model_slug,benchmark_id,score_numeric,other_info) values
    ('${id(999)}','lab/one','aa-intelligence-index-v4',50,'Artificial Analysis ID existing; Intelligence Index v4.3.2');`);
  const seedName = (await readdir(new URL('../migrations/', import.meta.url))).find(name => name.endsWith('_seed_artificial_analysis_publications.sql'));
  const seed = await read(`../migrations/${seedName}`);
  await rejects(db.exec(seed), /requires all four metrics/);
  for (let i = 1; i < prefixes.length; i++) {
    await db.query('insert into public.v2_benchmarks(benchmark_id,name) values ($1,$1)', [`${prefixes[i]}-v4`]);
    await db.query('insert into public.v2_benchmark_results(result_id,model_slug,benchmark_id,score_numeric,other_info) values ($1,$2,$3,10,$4)',
      [id(990 + i), 'lab/one', `${prefixes[i]}-v4`, 'Artificial Analysis ID existing; Intelligence Index v4.3.2']);
  }
  await db.exec(`update public.v2_benchmark_results set other_info='Artificial Analysis ID existing; Intelligence Index v4.3.3' where result_id='${id(991)}';`);
  await rejects(db.exec(seed), /unexpected or mixed methodologies/);
  await db.exec(`update public.v2_benchmark_results set other_info='Artificial Analysis ID existing; Intelligence Index v4.3.2' where result_id='${id(991)}';
    insert into public.v2_benchmark_results(result_id,model_slug,benchmark_id,score_numeric,other_info)
    values ('${id(989)}','lab/one','aa-intelligence-index-v5',70,'Artificial Analysis ID partial; Intelligence Index v5.0');`);
  await rejects(db.exec(seed), /unexpected or mixed methodologies/);
  assert.equal(await count('artificial_analysis_snapshots'), 0, 'partial future major never bootstraps a publication');
  await db.exec(`delete from public.v2_benchmark_results where result_id='${id(989)}';`);
  await db.exec(`insert into public.v2_benchmarks(benchmark_id,name) values ('aa-intelligence-index-v3','Historical');
    insert into public.v2_benchmark_results(result_id,model_slug,benchmark_id,score_numeric,other_info)
    values ('${id(988)}','lab/one','aa-intelligence-index-v3',40,'Artificial Analysis ID historical; Intelligence Index v3.0');`);
  await db.exec(seed); await db.exec(seed);
  assert.equal(await count('artificial_analysis_snapshots'), 1, 'bootstrap is idempotent and ignores empty v5');
  assert.equal(await count('v2_benchmark_results'), 5, 'bootstrap preserves current and historical scores');
  assert.equal((await db.query('select major_version from public.artificial_analysis_snapshots')).rows[0].major_version, 4, 'retained v3 does not become a publication');
  assert.equal((await db.query("select published from public.get_artificial_analysis_coverage() where benchmark_id='aa-intelligence-index-v4'")).rows[0].published, true);
  await db.exec('truncate public.artificial_analysis_snapshots, public.v2_benchmark_results, public.v2_benchmarks;');
  for (const role of ['anon', 'authenticated']) {
    await db.exec(`set role ${role}`);
    await rejects(publish(snapshot(1)), /permission denied/);
    await rejects(db.query('select * from public.get_artificial_analysis_coverage()'), /permission denied/);
    await rejects(db.query('select * from public.artificial_analysis_snapshots'), /permission denied/);
    await db.exec('reset role');
  }
  await db.exec('set role service_role');
  await rejects(db.query('delete from public.artificial_analysis_snapshots'), /permission denied/);
  await rejects(db.query("update public.artificial_analysis_snapshots set methodology_version='4.0'"), /permission denied/);
  const first = snapshot(1);
  assert.equal((await publish(first)).rows[0].id, first.snapshot_id);
  await publish(first);
  assert.equal(await count('artificial_analysis_snapshots'), 1, 'retry is idempotent');
  await rejects(publish({ ...first, methodology_version: '4.3.1' }), /identity reused/);
  assert.equal((await db.query('select * from public.get_artificial_analysis_coverage() where benchmark_id=$1', ['aa-intelligence-index-v4'])).rows[0].total_models, 1, 'configs count as one model');
  await db.exec(`insert into public.v2_benchmark_results(result_id,model_slug,benchmark_id,score_numeric,other_info) values
    ('${id(800)}','lab/unmatched','aa-intelligence-index-v4',20,'Intelligence Index v4.3.2'),
    ('${id(801)}','lab/hidden','aa-intelligence-index-v4',90,'Intelligence Index v4.3.2'),
    ('${id(802)}','lab/one','aa-intelligence-index-v4',null,'Intelligence Index v4.3.2');
    update public.v2_benchmark_results set effective_to='2020-01-01' where result_id='${id(802)}';`);
  assert.equal(Number((await db.query("select total_models from public.get_artificial_analysis_coverage() where benchmark_id='aa-intelligence-index-v4'")).rows[0].total_models), 2);
  const broken = snapshot(2, 5);
  broken.results[1].model_slug = 'missing'; broken.model_slugs.push('missing'); broken.source_owners['source-1'] = 'missing';
  await rejects(publish(broken), /foreign key/);
  assert.equal(await count('artificial_analysis_snapshots'), 1, 'projection failure rolls back publication');
  assert.equal(Number((await db.query("select count(*) as n from public.v2_benchmarks where benchmark_id like '%-v5'")).rows[0].n), 0, 'metadata rolled back too');
  await publish(snapshot(2));
  assert.equal(await count('artificial_analysis_snapshots'), 2, 'older payload retained');
  assert.equal(Number((await db.query("select count(*) as n from public.v2_benchmark_results where model_slug='lab/one' and score_numeric is not null and effective_to is null")).rows[0].n), 2, 'old matched configs retired');
  assert.equal(Number((await db.query("select count(*) as n from public.v2_benchmark_results where model_slug='lab/unmatched' and effective_to is null")).rows[0].n), 1, 'unmatched results retained');
  assert.equal((await db.query("select * from public.get_public_intelligence_index(100) where model_id='lab/one'")).rows.length, 2, 'retired configurations do not reappear in intelligence ranking');
  await rejects(publish({ ...snapshot(3), fetched_at: first.fetched_at }), /stale/);
  await rejects(publish({ ...snapshot(3), methodology_version: '4.2.0' }), /stale/);
  const invalid = snapshot(3); invalid.results[0].score_numeric = 'NaN';
  await rejects(publish(invalid), /invalid results/);
  const mismatched = snapshot(3); mismatched.results[0].other_info = 'Artificial Analysis ID source-0; Intelligence Index v4.3.1';
  await rejects(publish(mismatched), /invalid results/);
  const small = snapshot(3); small.results[0].score = '1e-7'; small.results[0].score_numeric = 1e-7;
  await publish(small);
  assert.equal(Number((await db.query('select score_numeric from public.v2_benchmark_results where result_id=$1', [small.results[0].result_id])).rows[0].score_numeric), 1e-7);
  await db.exec("insert into public.v2_benchmarks(benchmark_id,name) values ('aa-intelligence-index-v5','Future');");
  await db.exec(`insert into public.v2_benchmark_results(result_id,model_slug,benchmark_id,score_numeric) values ('${id(900)}','lab/one','aa-intelligence-index-v5',99);`);
  assert.equal((await db.query("select published from public.get_artificial_analysis_coverage() where benchmark_id='aa-intelligence-index-v5'")).rows[0].published, false, 'partial future import cannot become current');
  const v4State = async () => ({
    results: (await db.query("select result_id, score_numeric, other_info, effective_to from public.v2_benchmark_results where benchmark_id like '%-v4' order by result_id")).rows,
    coverage: (await db.query("select benchmark_id, total_models, published from public.get_artificial_analysis_coverage() where benchmark_id like '%-v4' order by benchmark_id")).rows,
  });
  const lastV4 = await v4State();
  await publish(snapshot(4, 5));
  assert.equal((await db.query("select published from public.get_artificial_analysis_coverage() where benchmark_id='aa-intelligence-index-v5'")).rows[0].published, true);
  assert.deepEqual(await v4State(), lastV4, 'v5 publication leaves the final v4 scores and coverage unchanged');
  await rejects(publish(snapshot(6)), /stale/);
  assert.deepEqual(await v4State(), lastV4, 'v4 cannot be republished once v5 exists');
  assert.equal(await count('artificial_analysis_snapshots'), 4);
  const capabilities = n => {
    const payload = snapshot(n, 5);
    for (const key of ['finance-and-accounting', 'strategy-and-ops', 'legal', 'healthcare-and-medical', 'engineering', 'economics']) {
      payload.benchmarks.push({ benchmark_id: `aa-capability-${key}-index`, name: key, total_models: 0, ascending_order: true });
    }
    return payload;
  };
  const scored = capabilities(5);
  const legal = { ...scored.results[0], result_id: id(902), benchmark_id: 'aa-capability-legal-index',
    result_key: 'lab/one:aa-capability-legal-index:source-0', other_info: 'Example; Artificial Analysis ID source-0; artificial_analysis_legal_index' };
  scored.results.push(legal);
  scored.benchmarks[6].total_models = 1;
  const active = async () => (await db.query("select score_numeric from public.v2_benchmark_results where benchmark_id='aa-capability-legal-index' and effective_to is null")).rows;
  await publish(scored);
  assert.equal((await active()).length, 1);
  const partial = capabilities(6);
  partial.benchmarks.pop();
  await rejects(publish(partial), /invalid results/);
  const brokenCapability = capabilities(6);
  brokenCapability.results.push({ ...legal, result_id: id(901), model_slug: 'missing', result_key: 'missing:aa-capability-legal-index:source-0' });
  brokenCapability.model_slugs.push('missing');
  brokenCapability.source_owners['source-0'] = 'missing';
  brokenCapability.results.shift();
  await rejects(publish(brokenCapability), /foreign key/);
  assert.equal(await count('artificial_analysis_snapshots'), 5, 'failed capability projection rolls back core publication');
  await publish(snapshot(6, 5));
  assert.equal((await active()).length, 1, 'legacy feed preserves capability boards');
  const withdrawn = capabilities(8);
  await publish(withdrawn);
  assert.deepEqual(await active(), []);
  const delayed = capabilities(7);
  delayed.results.push(legal);
  await rejects(publish(delayed), /stale/);
  await publish(scored);
  assert.deepEqual(await active(), [], 'neither delayed writes nor retries restore withdrawn scores');
  const future = { ...snapshot(9, 5), fetched_at: new Date(Date.now() + 1000).toISOString() };
  await publish(future);
  assert.equal(Number((await db.query("select count(*) as n from public.v2_benchmark_results where benchmark_id='aa-intelligence-index-v5' and (effective_to is null or effective_to > now())")).rows[0].n), 2, 'clock-skewed fetch retires old results immediately');
  console.log('AA snapshots: atomic rollback, retry identity, freshness, history, permissions, coverage and publication gating passed');
} finally { await db.close(); }
