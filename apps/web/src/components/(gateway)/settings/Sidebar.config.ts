// The settings menu: a rail of sections, each with its own list of pages.
// Every page is a real route; `match` lists extra paths (legacy or nested) that highlight it.

import type { LucideIcon } from "lucide-react";
import {
	AppWindow,
	ArrowLeftRight,
	AudioLines,
	Beaker,
	Bell,
	BellRing,
	BookUser,
	Boxes,
	BriefcaseBusiness,
	Building2,
	ChartColumn,
	ClipboardCheck,
	CodeXml,
	Coins,
	CreditCard,
	EyeOff,
	FolderKey,
	Globe,
	History,
	IdCard,
	KeyRound,
	KeySquare,
	Layers,
	LayoutDashboard,
	Link2,
	ListChecks,
	ListTree,
	LockKeyhole,
	LogIn,
	MessageSquareText,
	MessagesSquare,
	MonitorSmartphone,
	Network,
	PiggyBank,
	Plug,
	RadioTower,
	ReceiptText,
	RefreshCw,
	Route,
	ScrollText,
	Server,
	ServerCog,
	Settings,
	ShieldAlert,
	ShieldCheck,
	ShieldUser,
	Shuffle,
	Signpost,
	SlidersHorizontal,
	Tags,
	Telescope,
	Trash2,
	TrendingUp,
	User,
	UserLock,
	Users,
	Video,
	WalletCards,
	Waypoints,
	Webhook,
	Workflow,
} from "lucide-react";
import type { SettingsMessages } from "@/i18n/settings";

type RailMessages = SettingsMessages["sidebar"]["rail"];
export type RailPageKey = keyof RailMessages["pages"];
export type RailHeadingKey = keyof RailMessages["headings"];
export type RailSectionId = keyof RailMessages["sections"];

export type SettingsNavigationOptions = {
	showBroadcast?: boolean;
	showWebhooks?: boolean;
	showEnterprise?: boolean;
	showAutoRouting?: boolean;
	showClassifiers?: boolean;
	showWorkloadIdentity?: boolean;
	showSlackAgent?: boolean;
	showAccountSessions?: boolean;
	showInternal?: boolean;
	showOAuthApps?: boolean;
	providerMode?: boolean | "fake";
};

type Gate = Exclude<keyof SettingsNavigationOptions, "providerMode">;

/** Gates that are on unless a caller turns them off. */
const DEFAULT_ON: ReadonlySet<Gate> = new Set(["showBroadcast", "showWebhooks", "showEnterprise"]);

export type SettingsScope = "personal" | "workspace" | "provider";

export type NavItem = {
	href: string;
	/** English label, used by search and tests. The menu shows `labelKey` from the catalogue. */
	label: string;
	labelKey: RailPageKey;
	icon: LucideIcon;
	badge?: "Beta" | "Alpha";
	/** Extra route prefixes that highlight this page. */
	match?: string[];
	gate?: Gate;
};

export type NavGroup = {
	/** English heading, used by search and tests. */
	heading?: string;
	headingKey?: RailHeadingKey;
	scope: SettingsScope;
	items: NavItem[];
};

export type SettingsSection = {
	id: RailSectionId;
	/** English label, used by search and tests. */
	label: string;
	icon: LucideIcon;
	scope: SettingsScope;
	groups: NavGroup[];
};

const YOU_SECURITY: NavGroup = {
	heading: "Security",
	headingKey: "security",
	scope: "personal",
	items: [
		{ href: "/settings/account/mfa", label: "Two-step verification", labelKey: "twoStepVerification", icon: ShieldUser },
		{ href: "/settings/account/sessions", label: "Signed-in devices", labelKey: "signedInDevices", icon: MonitorSmartphone, gate: "showAccountSessions" },
		{ href: "/settings/authorized-apps", label: "Connected apps", labelKey: "connectedApps", icon: Link2 },
		{ href: "/settings/account/details", label: "Account details", labelKey: "accountDetails", icon: IdCard, match: ["/settings/account"] },
		{ href: "/settings/account/danger", label: "Delete account", labelKey: "deleteAccount", icon: Trash2 },
	],
};

const SECTIONS: SettingsSection[] = [
	{
		id: "you",
		label: "You",
		icon: User,
		scope: "personal",
		groups: [
			{
				scope: "personal",
				items: [
					{ href: "/settings/profile", label: "Profile", labelKey: "profile", icon: User },
					{ href: "/settings/preferences", label: "Preferences", labelKey: "preferences", icon: SlidersHorizontal },
					{ href: "/settings/account/workspaces", label: "Workspaces", labelKey: "workspaces", icon: ArrowLeftRight },
					{ href: "/settings/beta", label: "Feature preview", labelKey: "featurePreview", icon: Beaker },
				],
			},
			YOU_SECURITY,
			{
				heading: "Internal",
				headingKey: "internal",
				scope: "personal",
				items: [
					{ href: "/settings/internal/provider-review", label: "Provider review", labelKey: "providerReview", icon: ClipboardCheck, gate: "showInternal" },
				],
			},
		],
	},
	{
		id: "workspace",
		label: "Workspace",
		icon: Building2,
		scope: "workspace",
		groups: [
			{
				scope: "workspace",
				items: [
					{ href: "/settings/workspaces/settings", label: "General", labelKey: "general", icon: Settings, match: ["/settings/workspaces", "/settings/teams", "/settings/teams/settings"] },
					{ href: "/settings/notifications", label: "Notifications", labelKey: "notifications", icon: Bell },
					{ href: "/settings/workspaces/activity", label: "Activity", labelKey: "activity", icon: History },
					{ href: "/settings/privacy", label: "Privacy", labelKey: "privacy", icon: EyeOff },
				],
			},
			{
				heading: "Members & access",
				headingKey: "membersAccess",
				scope: "workspace",
				items: [
					{ href: "/settings/workspaces/members", label: "Members", labelKey: "members", icon: Users, match: ["/settings/teams/members"] },
					{ href: "/settings/workspaces/access", label: "Access", labelKey: "access", icon: UserLock, match: ["/settings/teams/access"] },
					{ href: "/settings/workspaces/enterprise", label: "Enterprise", labelKey: "enterprise", icon: BriefcaseBusiness, badge: "Beta", gate: "showEnterprise" },
					{ href: "/settings/workspaces/enterprise/sso", label: "Single sign-on", labelKey: "singleSignOn", icon: LogIn, badge: "Beta", gate: "showEnterprise" },
					{ href: "/settings/workspaces/enterprise/scim", label: "SCIM", labelKey: "scim", icon: RefreshCw, badge: "Beta", gate: "showEnterprise" },
					{ href: "/settings/workspaces/enterprise/directory", label: "Directory", labelKey: "directory", icon: BookUser, badge: "Beta", gate: "showEnterprise" },
					{ href: "/settings/workspaces/enterprise/departments", label: "Departments", labelKey: "departments", icon: Network, badge: "Beta", gate: "showEnterprise" },
				],
			},
		],
	},
	{
		id: "billing",
		label: "Billing",
		icon: CreditCard,
		scope: "workspace",
		groups: [
			{
				scope: "workspace",
				items: [
					{ href: "/settings/credits", label: "Credits", labelKey: "credits", icon: Coins, match: ["/settings/credits/onboarding", "/settings/tiers"] },
					{ href: "/settings/credits/transactions", label: "Transactions", labelKey: "transactions", icon: ReceiptText },
					{ href: "/settings/payment-methods", label: "Payment methods", labelKey: "paymentMethods", icon: WalletCards },
				],
			},
			{
				heading: "Spend",
				headingKey: "spend",
				scope: "workspace",
				items: [
					{ href: "/settings/budgets", label: "Budgets", labelKey: "budgets", icon: PiggyBank },
					{ href: "/settings/usage/alerts", label: "Spend alerts", labelKey: "spendAlerts", icon: BellRing },
				],
			},
		],
	},
	{
		id: "keys",
		label: "Keys",
		icon: KeyRound,
		scope: "workspace",
		groups: [
			{
				scope: "workspace",
				items: [
					{ href: "/settings/keys", label: "API keys", labelKey: "apiKeys", icon: KeyRound },
					{ href: "/settings/management-api-keys", label: "Management keys", labelKey: "managementKeys", icon: KeySquare, match: ["/settings/provisioning-keys"] },
					{ href: "/settings/trusted-workloads", label: "Trusted workloads", labelKey: "trustedWorkloads", icon: ServerCog, badge: "Beta", gate: "showWorkloadIdentity" },
				],
			},
			{
				heading: "Security",
				headingKey: "security",
				scope: "workspace",
				items: [
					{ href: "/settings/security", label: "Key security", labelKey: "keySecurity", icon: LockKeyhole },
					{ href: "/settings/guardrails", label: "Guardrails", labelKey: "guardrails", icon: ShieldCheck },
					{ href: "/settings/classifiers", label: "Classifiers", labelKey: "classifiers", icon: Tags, badge: "Beta", gate: "showClassifiers" },
				],
			},
		],
	},
	{
		id: "models",
		label: "Models",
		icon: Waypoints,
		scope: "workspace",
		groups: [
			{
				heading: "Routing",
				headingKey: "routing",
				scope: "workspace",
				items: [
					{ href: "/settings/routing", label: "Defaults", labelKey: "routingDefaults", icon: Signpost },
					{ href: "/settings/routing/access", label: "Model access", labelKey: "modelAccess", icon: ListChecks },
					{ href: "/settings/routing/auto", label: "Auto routing", labelKey: "autoRouting", icon: Shuffle, badge: "Alpha", gate: "showAutoRouting" },
					{ href: "/settings/routing/dynamic", label: "Dynamic routes", labelKey: "dynamicRoutes", icon: Route, match: ["/settings/routing/demo"] },
				],
			},
			{
				scope: "workspace",
				items: [
					{ href: "/settings/byok", label: "Bring your own key", labelKey: "bringYourOwnKey", icon: FolderKey },
					{ href: "/settings/presets", label: "Presets", labelKey: "presets", icon: Workflow },
					{ href: "/settings/presets/experiments", label: "Preset feedback", labelKey: "presetFeedback", icon: MessageSquareText, badge: "Alpha" },
					{ href: "/settings/workspaces/private-models", label: "Private models", labelKey: "privateModels", icon: Boxes, badge: "Beta" },
				],
			},
		],
	},
	{
		id: "connect",
		label: "Connect",
		icon: Plug,
		scope: "workspace",
		groups: [
			{
				scope: "workspace",
				items: [
					{ href: "/settings/apps", label: "Apps", labelKey: "apps", icon: AppWindow },
					{ href: "/settings/slack", label: "Slack", labelKey: "slack", icon: MessagesSquare, badge: "Alpha", gate: "showSlackAgent" },
					{ href: "/settings/broadcast", label: "Broadcast", labelKey: "broadcast", icon: RadioTower, match: ["/settings/observability"], gate: "showBroadcast" },
					{ href: "/settings/webhooks", label: "Webhooks", labelKey: "webhooks", icon: Webhook, gate: "showWebhooks" },
					{ href: "/settings/oauth-apps", label: "OAuth apps", labelKey: "oauthApps", icon: CodeXml, gate: "showOAuthApps" },
				],
			},
		],
	},
	{
		id: "observe",
		label: "Observe",
		icon: ChartColumn,
		scope: "workspace",
		groups: [
			{
				heading: "Usage",
				headingKey: "usage",
				scope: "workspace",
				items: [
					{ href: "/settings/usage/overview", label: "Overview", labelKey: "overview", icon: LayoutDashboard, match: ["/settings/usage"] },
					{ href: "/settings/usage/trends", label: "Trends", labelKey: "trends", icon: TrendingUp },
					{ href: "/settings/usage/explore", label: "Explore", labelKey: "explore", icon: Telescope },
					{ href: "/settings/usage/geography", label: "Geography", labelKey: "geography", icon: Globe },
					{ href: "/settings/usage/guardrails", label: "Guardrail activity", labelKey: "guardrailActivity", icon: ShieldAlert },
				],
			},
			{
				heading: "Logs",
				headingKey: "logs",
				scope: "workspace",
				items: [
					{ href: "/settings/usage/logs/requests", label: "Requests", labelKey: "requests", icon: ScrollText, match: ["/settings/usage/logs"] },
					{ href: "/settings/usage/logs/upstream", label: "Upstream requests", labelKey: "upstreamRequests", icon: Server },
					{ href: "/settings/usage/logs/sessions", label: "Request sessions", labelKey: "requestSessions", icon: ListTree },
					{ href: "/settings/usage/logs/videos", label: "Videos", labelKey: "videos", icon: Video },
					{ href: "/settings/usage/logs/batches", label: "Batches", labelKey: "batches", icon: Layers },
					{ href: "/settings/usage/logs/realtime", label: "Realtime sessions", labelKey: "realtimeSessions", icon: AudioLines },
				],
			},
		],
	},
];

const PROVIDER_SECTIONS: SettingsSection[] = [
	{
		id: "you",
		label: "You",
		icon: User,
		scope: "personal",
		groups: [
			{ scope: "personal", items: [{ href: "/settings/profile", label: "Profile", labelKey: "profile", icon: User }] },
			YOU_SECURITY,
		],
	},
	{
		id: "provider",
		label: "Provider",
		icon: Building2,
		scope: "provider",
		groups: [
			{
				scope: "provider",
				items: [
					{ href: "/settings/provider/hub", label: "Provider Hub", labelKey: "providerHub", icon: ChartColumn },
					{ href: "/settings/provider/models", label: "Your models", labelKey: "yourModels", icon: Boxes, match: ["/settings/account/providers"] },
					{ href: "/settings/provider/review", label: "Provider profile", labelKey: "providerProfile", icon: ClipboardCheck },
					{ href: "/settings/provider/integrations", label: "Integrations", labelKey: "integrations", icon: Webhook },
				],
			},
		],
	},
];

function isVisible(item: NavItem, options?: SettingsNavigationOptions): boolean {
	if (!item.gate) return true;
	return options?.[item.gate] ?? DEFAULT_ON.has(item.gate);
}

/** The sections and pages this account can see. Empty groups and sections are dropped. */
export function getSettingsSections(options?: SettingsNavigationOptions): SettingsSection[] {
	const sections = options?.providerMode ? PROVIDER_SECTIONS : SECTIONS;
	function visibleItems(group: NavGroup) {
		const items = group.items.filter((item) => isVisible(item, options));
		if (options?.providerMode !== "fake" || group.scope !== "provider") return items;
		return items.map((item) => ({
			...item,
			href: item.href + "?demo=fake",
			match: [item.href, ...(item.match ?? [])],
		}));
	}
	return sections
		.map((section) => ({
			...section,
			groups: section.groups
				.map((group) => ({ ...group, items: visibleItems(group) }))
				.filter((group) => group.items.length > 0),
		}))
		.filter((section) => section.groups.length > 0);
}

/** Every visible page as flat groups (section groups in order), for search and the header search. */
export function getSettingsSidebar(options?: SettingsNavigationOptions): NavGroup[] {
	return getSettingsSections(options).flatMap((section) => section.groups);
}

export type ResolvedSettingsNav = {
	section: SettingsSection;
	group: NavGroup;
	item: NavItem;
};

const matchesPrefix = (pathname: string, prefix: string) => pathname === prefix || pathname.startsWith(`${prefix}/`);

/** The page `pathname` belongs to: the visible page with the longest matching href or `match` prefix. */
export function getActiveSettingsNav(pathname: string, options?: SettingsNavigationOptions): ResolvedSettingsNav | null {
	let best: (ResolvedSettingsNav & { length: number }) | null = null;
	for (const section of getSettingsSections(options)) {
		for (const group of section.groups) {
			for (const item of group.items) {
				for (const prefix of [item.href, ...(item.match ?? [])]) {
					if (matchesPrefix(pathname, prefix) && (!best || prefix.length > best.length)) {
						best = { section, group, item, length: prefix.length };
					}
				}
			}
		}
	}
	return best ? { section: best.section, group: best.group, item: best.item } : null;
}
