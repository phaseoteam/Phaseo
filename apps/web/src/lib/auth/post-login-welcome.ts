/**
 * The welcome email goes to new sign-ups only, and not to a workspace that started restricted (the
 * owner's email domain is on the sign-up blocklist): those accounts see the review page instead.
 */
export function shouldSendSignupWelcome(args: { createdPersonalTeam: boolean; email: string | null | undefined; workspaceRestricted: boolean }): boolean {
	return args.createdPersonalTeam && Boolean(args.email) && !args.workspaceRestricted;
}
