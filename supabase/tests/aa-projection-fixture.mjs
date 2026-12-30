import { readFile } from 'node:fs/promises';

export async function installSnapshotTable(db) {
  const schema = path => readFile(new URL(`../schemas/${path}.sql`, import.meta.url), 'utf8');
  await db.exec('create schema if not exists private; grant usage on schema private to service_role;');
  for (const path of [
    'private/functions/on_aa_public_snapshot',
    'public/tables/artificial_analysis_public_snapshots',
    'private/tables/aa_public_models',
    'private/functions/project_aa_public_models',
  ]) await db.exec(await schema(path));
}
