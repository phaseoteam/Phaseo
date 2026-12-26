import assert from "node:assert/strict";
import test from "node:test";
import { extractSchema } from "./schema.mjs";

const extract = sql => extractSchema(["fixture.sql"], () => sql);

test("reports foreign keys, array checks and RLS without splitting array literals", () => {
	const { entities, relationships } = extract(`
		CREATE TABLE public.workspaces (id uuid PRIMARY KEY);
		CREATE TABLE private.policies (
			workspace_id uuid NOT NULL,
			actions text[] DEFAULT ARRAY['one','two'],
			CONSTRAINT allowed CHECK (actions <@ ARRAY['one','two']),
			CONSTRAINT owner FOREIGN KEY (workspace_id) REFERENCES public.workspaces(id)
		);
		ALTER TABLE private.policies ENABLE ROW LEVEL SECURITY;
	`);
	assert.equal(entities["table:private.policies"].data.rowLevelSecurity, true);
	assert.equal(entities["column:private.policies/actions"].data.type, "text[]");
	assert.ok(entities["constraint:private.policies/allowed"]);
	assert.ok(relationships.some(r => r.kind === "foreign-key" &&
		r.from === "column:private.policies/workspace_id" && r.to === "column:public.workspaces/id"));
});

test("adding a trigger modifies the existing Supabase MFA table", () => {
	const before = extract("-- no trigger");
	const after = extract(`
		CREATE TRIGGER notify AFTER INSERT OR UPDATE OF status ON auth.mfa_factors
		FOR EACH ROW EXECUTE FUNCTION private.notify();
	`);
	const id = "table:auth.mfa_factors";
	assert.deepEqual(before.entities[id].data.triggers, {});
	assert.match(after.entities[id].data.triggers.notify, /private.notify/);
	assert.deepEqual(extract("-- no trigger"), before);
});
