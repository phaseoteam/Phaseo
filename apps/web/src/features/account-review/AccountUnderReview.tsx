import type { ReactNode } from "react";
import { useQuery, useSuspenseQuery } from "@tanstack/react-query";
import { ShieldAlert } from "lucide-react";
import { Link } from "@/i18n/navigation";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { buttonVariants } from "@/components/ui/button";
import { useLocale, useTranslations } from "@/i18n/react";
import { shellDataQuery } from "@/components/header/shellData";
import { useNoticeStackHeight } from "@/components/layout/useNoticeStackHeight";
import { toAccountQueryScope } from "@/lib/query/queryKeys";
import { workspaceRestrictionQuery } from "./accountReview.functions";

const SUPPORT_EMAIL = "support@phaseo.app";

// Workspace restricted mode in the dashboard. A restricted workspace keeps the dashboard (logs, usage, settings,
// keys); a slim banner says it is under review, and the actions it can't take (sending chat messages, buying or
// redeeming credit) show the fuller notice in their place. web-api and the gateway refuse those actions on their
// own, so this is the explanation, not the enforcement.

/**
 * Whether the signed-in person's active workspace is restricted. False for signed-out visitors and while the
 * status loads, so nothing waits on it; the servers refuse restricted actions either way.
 */
export function useWorkspaceRestricted(): boolean {
	// The shell's account data (already loaded for the header) names the active user and workspace.
	const locale = useLocale();
	const { data: shell } = useSuspenseQuery(shellDataQuery(locale));
	const scope = toAccountQueryScope({ userId: shell.account.user?.id, workspaceId: shell.account.currentTeamId ?? shell.account.teams[0]?.id });
	const { data } = useQuery({ ...workspaceRestrictionQuery(scope), enabled: Boolean(shell.account.isLoggedIn && scope.userId) });
	return data?.restricted === true;
}

/** The fuller notice shown in place of an action a restricted workspace can't take. */
export function AccountUnderReview({ className }: { className?: string }) {
	const t = useTranslations("SettingsUI");
	return (
		<Alert className={["rounded-md p-4", className].filter(Boolean).join(" ")}>
			<ShieldAlert aria-hidden="true" />
			<AlertTitle>{t("accountReview.title")}</AlertTitle>
			<AlertDescription className="space-y-3">
				<p>{t("accountReview.body")}</p>
				<p>{t("accountReview.contactPrompt")}</p>
				<div className="flex flex-wrap gap-2 pt-1">
					<a href={`mailto:${SUPPORT_EMAIL}`} className={buttonVariants({ size: "sm", className: "rounded-md" })}>
						{t("accountReview.emailSupport")}
					</a>
					<Link href="/contact" className={buttonVariants({ size: "sm", variant: "outline", className: "rounded-md" })}>
						{t("accountReview.contactForm")}
					</Link>
				</div>
			</AlertDescription>
		</Alert>
	);
}

/** Renders the children, or the review notice in their place when the active workspace is restricted. */
export function ReviewGate({ children, className }: { children: ReactNode; className?: string }) {
	if (useWorkspaceRestricted()) return <AccountUnderReview className={className} />;
	return <>{children}</>;
}

/**
 * The slim banner at the top of every signed-in dashboard page for a restricted workspace. Fixed in the notice
 * stack above the header, like the model deprecation notice, so the chat root and sticky chrome start below it.
 */
export function RestrictedWorkspaceBanner() {
	const restricted = useWorkspaceRestricted();
	const barRef = useNoticeStackHeight("review");
	const t = useTranslations("SettingsUI");
	if (!restricted) return null;
	return (
		<>
			<div ref={barRef} className="fixed inset-x-0 top-[var(--review-notice-top,0px)] z-[60] bg-background px-4 py-2">
				<Alert className="mx-auto max-w-[1280px] rounded-md px-3 py-2">
					<ShieldAlert aria-hidden="true" />
					<AlertDescription className="text-xs lg:text-sm">
						<span>{t("accountReview.banner")}</span>{" "}
						<Link href="/contact" className="whitespace-nowrap font-semibold underline underline-offset-4">
							{t("accountReview.bannerContact")}
						</Link>
					</AlertDescription>
				</Alert>
			</div>
			{/* Holds the bar's place in the flow so the sticky header starts below it. */}
			<div aria-hidden style={{ height: "var(--review-notice-bar-height, 0px)" }} />
		</>
	);
}
