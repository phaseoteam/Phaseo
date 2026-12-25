import type { Env } from "@/env";
import { requireUser } from "@/auth/requireUser";
import { platformAdminAccess } from "@/security/adminAccess";
import { getDataClient } from "@/data/supabase";

export async function getAdminUser(request: Request, env: Env) {
	const user = await requireUser(request, env);
	if (!user) return null;
	const role = await getDataClient(env)
		.from("users")
		.select("role")
		.eq("user_id", user.id)
		.maybeSingle();
	if (role.error || !(await platformAdminAccess(env, user, role.data?.role))) return null;
	return user;
}

export function isCrossSiteBrowserRequest(request: Request) {
	return request.headers.get("sec-fetch-site")?.toLowerCase() === "cross-site";
}
