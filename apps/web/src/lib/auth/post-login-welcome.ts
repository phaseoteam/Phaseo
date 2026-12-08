/**
 * The welcome email goes to new sign-ups only, and only once a lookup has confirmed the workspace is
 * unrestricted. A workspace that started restricted (the owner's email domain is on the sign-up
 * blocklist) sees the review page instead, and an unknown status (null: the lookup failed) gets no
 * welcome either.
 */
export function shouldSendSignupWelcome(args: { createdPersonalTeam: boolean; email: string | null | undefined; workspaceRestricted: boolean | null }): boolean {
	return args.createdPersonalTeam && Boolean(args.email) && args.workspaceRestricted === false;
}
