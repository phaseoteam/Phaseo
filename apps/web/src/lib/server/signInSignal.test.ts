import { expect, it, vi } from "vitest";
import { reportSignInSignal } from "./signInSignal";

const reportSignIn = vi.hoisted(() => vi.fn());
vi.mock("cloudflare:workers", () => ({ env: { WEB_API: { reportSignIn } } }));

it("groups case variations without sending addresses and tolerates a binding outage", async () => {
	const log = vi.spyOn(console, "error").mockImplementation(() => {});
	try {
		await reportSignInSignal("password", " Person@example.invalid ");
		reportSignIn.mockRejectedValueOnce(new Error("private"));
		await reportSignInSignal("password", "person@example.invalid");
		expect(reportSignIn).toHaveBeenCalledTimes(2);
		expect(reportSignIn.mock.calls[0]).toEqual(reportSignIn.mock.calls[1]);
		expect(reportSignIn.mock.calls[0][0].account).toMatch(/^[a-f0-9]{64}$/);
		expect(log).toHaveBeenCalledWith("security_sign_in_signal_failed");
	} finally {
		log.mockRestore();
	}
});
