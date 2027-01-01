import { expect, it, vi } from "vitest";
import { recentAttempts } from "./provider-hub-attempts";

it("requests only tier aggregates for the provider and model at the report cutoff", async () => {
	const data = [{ service_tier: "standard", first_attempts: 10, first_successes: 9, retries: 0, retry_successes: 0 }];
	const rpc = vi.fn().mockResolvedValue({ data, error: null });
	const client = { rpc } as unknown as Parameters<typeof recentAttempts>[0];
	expect(await recentAttempts(client, "ours", "lab/model", 3_600_000)).toEqual(data);
	expect(rpc).toHaveBeenCalledWith("get_v2_provider_hub_recent_attempts", {
		p_provider_slug: "ours", p_model_slug: "lab/model", p_as_of: "1970-01-01T01:00:00.000Z",
	});
});

it("keeps missing or failed attempt metrics unavailable", async () => {
	const rpc = vi.fn().mockResolvedValueOnce({ error: true, data: [{}] }).mockResolvedValueOnce({ data: null });
	const client = { rpc } as unknown as Parameters<typeof recentAttempts>[0];
	expect(await recentAttempts(client, "ours", "lab/model", 0)).toEqual([]);
	expect(await recentAttempts(client, "ours", "lab/model", 0)).toEqual([]);
});
