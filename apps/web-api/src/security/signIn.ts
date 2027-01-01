import { getDataClient } from "@/data/supabase";
import type { Env } from "@/env";
import { alertsConfigured, fingerprint, queueAlert } from "./alerts";

export type SignInSignal = { kind: "password" | "mfa" | "device"; account: string };

export async function recordSignInSignal(env: Env, { kind, account }: SignInSignal) {
	if (!alertsConfigured(env) || !account) return;
	const ref = (await fingerprint(account)).slice(0, 16);
	if (kind === "device") {
		const { data, error } = await getDataClient(env).from("users").select("role").eq("user_id", account).maybeSingle();
		if (error) throw new Error("Device role lookup failed");
		if (data?.role === "admin") {
			await queueAlert(env, "device/" + ref, "New browser at admin sign-in. Account reference " + ref + ". Review Supabase Auth sessions.", 900);
		}
		return;
	}
	if (kind !== "password" && kind !== "mfa") return;
	const label = kind === "password" ? "password sign-ins for one submitted address" : "MFA login verifications for one account";
	await queueAlert(env, kind + "/" + ref,
		"Five failed " + label + " within ten minutes. " + (kind === "password" ? "Address" : "Account") +
		" reference " + ref + ". Review Supabase Auth logs.", 900, true);
}
