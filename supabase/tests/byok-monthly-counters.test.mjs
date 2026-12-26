import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";

const { PGlite } = await import(process.env.PGLITE_MODULE ?? "@electric-sql/pglite");
const sql = (name) => readFile(new URL(`../schemas/public/${name}.sql`, import.meta.url), "utf8");

test("gateway BYOK counters share a UTC workspace total and deduplicate settlement retries", async (t) => {
	const db = new PGlite();
	t.after(() => db.close());
	const workspace = "00000000-0000-4000-8000-000000000001";
	const other = "00000000-0000-4000-8000-000000000002";
	await db.exec(`
		create role anon;
		create role authenticated;
		create role service_role;
		create schema private;
		create table private.usage_workspace_identity (workspace_id uuid primary key);
		insert into private.usage_workspace_identity values ('${workspace}'), ('${other}');
	`);
	await db.exec(await sql("tables/workspace_byok_monthly_usage"));
	await db.exec(await sql("tables/workspace_byok_monthly_usage_events"));
	const counter = "increment_workspace_byok_monthly_request_count";
	for (const suffix of ["_by", "_once", ""]) {
		await db.exec(await sql(`functions/${counter}${suffix}`));
	}
	const grants = await db.query(`
		select proname from pg_proc
		where pronamespace = 'public'::regnamespace and proname = any($1)
		  and has_function_privilege('service_role', oid, 'execute')
		  and not has_function_privilege('anon', oid, 'execute')
		  and not has_function_privilege('authenticated', oid, 'execute')
	`, [[counter, counter + "_by", counter + "_once"]]);
	assert.equal(grants.rows.length, 3);

	await db.exec("set role service_role");
	const now = "2026-03-01T00:30:00+01:00";
	const single = `select * from public.${counter}(p_workspace_id => $1, p_now => $2)`;
	const batch = `select * from public.${counter}_by(p_workspace_id => $1, p_now => $2, p_request_count => 3)`;
	const keyed = `select * from public.${counter}_once(
		p_workspace_id => $1, p_now => $2, p_request_count => 1, p_idempotency_key => 'video_capture:1')`;
	const first = (await db.query(single, [workspace, now])).rows;
	assert.deepEqual(first, [{ month_start: new Date("2026-02-01T00:00:00Z"), request_count: 1 }]);
	assert.equal((await db.query(batch, [workspace, now])).rows[0].request_count, 4);
	assert.equal((await db.query(keyed, [workspace, now])).rows[0].request_count, 5);
	assert.equal((await db.query(keyed, [workspace, now])).rows[0].request_count, 5);
	assert.equal((await db.query(keyed, [other, now])).rows[0].request_count, 1);
	assert.equal((await db.query(keyed, [workspace, "2026-03-01T00:00:00Z"])).rows[0].request_count, 1);
	assert.equal((await db.query(single, [workspace, now])).rows[0].request_count, 6);
});
