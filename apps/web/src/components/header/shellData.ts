// Server data the site shell needs on every page: the signed-in account
// (header, notices, search) and the capability flags that gate menu items.
// One server function loads them once per request and the shell reads it
// with useSuspenseQuery.
import { queryOptions } from "@tanstack/react-query";
import { createServerFn } from "@tanstack/react-start";
import { defaultLocale, isPublicLocale } from "@/i18n/locales";
import { isThirdPartyOAuthEnabled } from "@/lib/oauth/thirdPartyOAuth";

const loadShellData = createServerFn({ method: "GET" })
	.validator((locale: string) => (isPublicLocale(locale) ? locale : defaultLocale))
	// The locale only keys the cache now; nothing in the shell data is translated.
	.handler(async () => {
		const [{ getHeaderAccountData }, flags, { catalogueGamesEnabled }] = await Promise.all([
			import("./getHeaderAccountData"),
			import("@/lib/flags"),
			import("@/lib/games/preview"),
		]);
		const [account, autoRouting, classifiers, workloadIdentity, slackAgent, accountSessions, enterprise, webhooks, video, realtime, games] = await Promise.all([
			getHeaderAccountData(),
			flags.autoRoutingFlag().catch(() => false),
			flags.requestClassifiersFlag().catch(() => false),
			flags.workloadIdentityFlag().catch(() => false),
			flags.slackAgentSettingsEnabled().catch(() => false),
			flags.accountSessionsEnabled(),
			flags.enterpriseSelfServePreviewEnabled().catch(() => false),
			flags.webhookSettingsEnabled().catch(() => false),
			flags.videoApiFlag().catch(() => false),
			flags.realtimeVoiceFlag().catch(() => false),
			catalogueGamesEnabled().catch(() => false),
		]);
		return {
			account,
			capabilities: { autoRouting, classifiers, workloadIdentity, slackAgent, accountSessions, enterprise, webhooks, video, realtime, games, oauthApps: isThirdPartyOAuthEnabled() },
		};
	});

export type ShellData = Awaited<ReturnType<typeof loadShellData>>;

export const shellDataQuery = (locale: string) =>
	queryOptions({
		queryKey: ["site-shell", locale],
		queryFn: () => loadShellData({ data: locale }),
		staleTime: 60_000,
	});
