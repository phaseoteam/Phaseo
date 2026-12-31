import { queryOptions } from "@tanstack/react-query";
import { createServerFn } from "@tanstack/react-start";

export const getHomePageFlags = createServerFn({ method: "GET" }).handler(async () => {
	const { enterpriseSelfServePreviewEnabled } = await import("@/lib/flags");
	return { showEnterprisePreview: await enterpriseSelfServePreviewEnabled() };
});

export const homePageFlagsQuery = () =>
	queryOptions({
		queryKey: ["home-page-flags"],
		queryFn: () => getHomePageFlags(),
	});
