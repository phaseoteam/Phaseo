import { Suspense, type ReactNode } from "react";
import { Outlet } from "@tanstack/react-router";
import { useSuspenseQuery } from "@tanstack/react-query";
import { ShieldAlert } from "lucide-react";
import Link from "@/components/link";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { buttonVariants } from "@/components/ui/button";
import { useTranslations } from "@/i18n/react";
import { workspaceRestrictionQuery } from "./accountReview.functions";

const SUPPORT_EMAIL = "support@phaseo.app";

/** What a member of a restricted workspace sees instead of the dashboard. */
export function AccountUnderReview() {
	const t = useTranslations("SettingsUI");
	return (
		<div className="container mx-auto flex w-full max-w-2xl flex-1 flex-col px-4 py-12 sm:py-16">
			<Alert className="rounded-md p-5">
				<ShieldAlert aria-hidden="true" />
				<AlertTitle className="text-base">{t("accountReview.title")}</AlertTitle>
				<AlertDescription className="space-y-3">
					<p>{t("accountReview.body")}</p>
					<p>{t("accountReview.contactPrompt")}</p>
				</AlertDescription>
			</Alert>
			<div className="mt-6 flex flex-wrap gap-3">
				<a href={`mailto:${SUPPORT_EMAIL}`} className={buttonVariants({ className: "rounded-md" })}>
					{t("accountReview.emailSupport")}
				</a>
				<Link href="/contact" className={buttonVariants({ variant: "outline", className: "rounded-md" })}>
					{t("accountReview.contactForm")}
				</Link>
			</div>
		</div>
	);
}

/**
 * Renders the signed-in app only when the active workspace isn't restricted. Signed-out visitors and
 * unrestricted workspaces see the children unchanged.
 */
export function WorkspaceReviewGate({ children }: { children: ReactNode }) {
	const { data } = useSuspenseQuery(workspaceRestrictionQuery());
	if (data.restricted) return <AccountUnderReview />;
	return <>{children}</>;
}

/** A layout route's outlet behind the review gate (gateway and onboarding pages). */
export function ReviewGatedOutlet() {
	return (
		<Suspense fallback={null}>
			<WorkspaceReviewGate>
				<Outlet />
			</WorkspaceReviewGate>
		</Suspense>
	);
}
