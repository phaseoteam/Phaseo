import { openHolder, type SharedSession } from "@confidential.ai/c8s-verify/holder";
import { CONFIDENTIAL_AI_CONFIG } from "./config";

export function openSession(shared: SharedSession) {
	return openHolder(shared, {
		baseUrl: CONFIDENTIAL_AI_CONFIG.baseUrl,
		fetch: (url, init) => fetch(url, { ...init, redirect: "manual" }),
	});
}
