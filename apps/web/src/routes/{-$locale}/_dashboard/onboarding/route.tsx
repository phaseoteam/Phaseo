import { createFileRoute } from "@tanstack/react-router";
import { ReviewGatedOutlet } from "@/features/account-review/AccountUnderReview";

// A restricted workspace sees the account-under-review page instead.
export const Route = createFileRoute("/{-$locale}/_dashboard/onboarding")({
	component: ReviewGatedOutlet,
});
