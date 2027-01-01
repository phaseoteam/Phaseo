type Signal = { kind: "password" | "mfa" | "device"; account: string };

export async function reportSignInSignal(kind: Signal["kind"], account: string) {
	if (!account || process.env.NODE_ENV === "development") return;
	try {
		const runtime = "cloudflare:workers";
		const workers = await import(/* @vite-ignore */ runtime);
		const service = workers.env.WEB_API as { reportSignIn(signal: Signal): Promise<void> } | undefined;
		if (!service) return;
		if (kind === "password") {
			const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(account.trim().toLowerCase()));
			account = Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, "0")).join("");
		}
		await service.reportSignIn({ kind, account });
	} catch {
		console.error("security_sign_in_signal_failed");
	}
}
