import SettingsPageSkeleton from "@/components/(gateway)/settings/SettingsPageSkeleton";
import SettingsSidebar, { SettingsMobileNav } from "@/components/(gateway)/settings/Sidebar";
import { useSuspenseQuery } from "@tanstack/react-query";
import { parseAsString, useQueryState } from "nuqs";
import { usePathname } from "@/i18n/navigation";
import { Outlet } from "@tanstack/react-router";
import type { RouteMetadataInput } from "@/lib/start/metadata";
import { SidebarInset, SidebarProvider } from "@/components/ui/sidebar";
import { Suspense } from "react";
import NoFooterStyle from "@/components/layout/NoFooterStyle";
import StepUpDialogHost from "@/components/step-up/StepUpDialogHost";
import { getSettingsMessages } from "@/i18n/settings";
import { isPublicLocale, type PublicLocale } from "@/i18n/routing";
import { PrivateSettingsProvider } from "@/components/(gateway)/settings/PrivateSettingsQuery";
import { settingsLayoutQuery } from "./settings.functions";

export async function getSettingsLayoutMetadata({ params }: RouteMetadataInput) {
	const { locale } = params;
	const messages = getSettingsMessages((isPublicLocale(locale) ? locale : "en-GB") as PublicLocale);
	return { title: messages.pages.settings, robots: { index: false, follow: false } };
}

// The signed-out redirect to sign-in runs in the route's beforeLoad
// (routes/{-$locale}/_dashboard/settings/route.tsx), which also loads this query.
export default function SettingsLayout() {
	const { data } = useSuspenseQuery(settingsLayoutQuery());
	const pathname = usePathname();
	const [demo] = useQueryState("demo", parseAsString);
	if (!data.signedIn) return null;

	const fakeProvider = data.showInternal && pathname.startsWith("/settings/provider/") && demo === "fake";
	const providerMode = fakeProvider ? "fake" : data.providerMode;

	return (
		<>
			<NoFooterStyle />
			{/* "Confirm it's you" before sensitive actions anywhere in settings. */}
			<StepUpDialogHost />

			<SidebarProvider defaultOpen className="flex min-h-[calc(100dvh-var(--site-header-height,3.75rem)-var(--site-notice-height,0px)-1px)] overflow-visible">
				{/* Desktop: section rail and page list, sticky under the site notice and header. */}
				<SettingsSidebar key={String(providerMode)} {...data} providerMode={providerMode} />
				<SidebarInset className="flex w-0 min-w-0 flex-1 flex-col overflow-visible bg-background">
					<div className="container mx-auto flex min-h-full min-w-0 w-full flex-col px-4 sm:px-5 lg:px-6 xl:px-8">
						<div className="min-w-0 w-full flex-1 pb-8 pt-5 [&>*]:mx-auto">
							{/* Phones and tablets: "Section / Page" bar that opens the menu as a sheet. */}
							<SettingsMobileNav key={String(providerMode)} {...data} providerMode={providerMode} />
							<Suspense fallback={<SettingsPageSkeleton />}>
								<PrivateSettingsProvider key={`${data.userId}:${data.workspaceId}`} scope={{ userId: data.userId ?? null, workspaceId: data.workspaceId }}>
									<Outlet />
								</PrivateSettingsProvider>
							</Suspense>
						</div>
					</div>
				</SidebarInset>
			</SidebarProvider>
		</>
	);
}
