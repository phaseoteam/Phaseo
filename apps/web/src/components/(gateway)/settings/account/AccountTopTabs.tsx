import { settingsStringKey } from "@/i18n/settings-string-keys";

import * as React from "react";
import Link from "@/components/link";
import { usePathname } from "@/lib/navigation";
import { useTranslations } from "@/i18n/react";

import { cn } from "@/lib/utils";

type Tab = {
	href: string;
	label: string;
};

const TABS: Tab[] = [
	{ href: "/settings/account/details", label: "Details" },
	{ href: "/settings/account/mfa", label: "MFA" },
	{ href: "/settings/account/sessions", label: "Sessions" },
	{ href: "/settings/account/danger", label: "Danger Zone" },
];

export default function AccountTopTabs() {
	const t = useTranslations("SettingsUI");
	const pathname = usePathname() ?? "";

	const containerRef = React.useRef<HTMLDivElement | null>(null);
	const tabRefs = React.useRef<Record<string, HTMLAnchorElement | null>>({});
	const [indicator, setIndicator] = React.useState({
		left: 0,
		width: 0,
		opacity: 0,
	});

	const activeHref =
		TABS.find((t) => pathname === t.href || pathname.startsWith(t.href + "/"))
			?.href ?? TABS[0].href;

	const setIndicatorToHref = React.useCallback((href: string) => {
		const container = containerRef.current;
		const el = tabRefs.current[href];
		if (!container || !el) return;

		const containerRect = container.getBoundingClientRect();
		const rect = el.getBoundingClientRect();
		setIndicator({
			left: rect.left - containerRect.left,
			width: rect.width,
			opacity: 1,
		});
	}, []);

	React.useEffect(() => {
		const update = () => setIndicatorToHref(activeHref);
		const raf = requestAnimationFrame(update);
		window.addEventListener("resize", update);
		return () => {
			cancelAnimationFrame(raf);
			window.removeEventListener("resize", update);
		};
	}, [activeHref, setIndicatorToHref]);

	return (
		// oxlint-disable-next-line jsx-a11y/no-noninteractive-element-interactions -- onMouseLeave only moves the decorative underline back to the active tab; the links are the controls
		<nav
			ref={containerRef}
			className="relative flex gap-4 border-b border-border"
			onMouseLeave={() => setIndicatorToHref(activeHref)}
			aria-label={t("strings.Account navigation" as never)}
		>
			<div
				aria-hidden="true"
				className="pointer-events-none absolute bottom-0 h-0.5 rounded bg-muted-foreground transition-[left,width,opacity] duration-200 ease-out"
				style={{
					left: indicator.left,
					width: indicator.width,
					opacity: indicator.opacity,
				}}
			/>

			{TABS.map((tab) => {
				const active = tab.href === activeHref;
				return (
					<Link
						key={tab.href}
						href={tab.href}
						aria-current={active ? "page" : undefined}
						ref={(el) => {
							tabRefs.current[tab.href] = el;
						}}
						onMouseEnter={() => setIndicatorToHref(tab.href)}
						onFocus={() => setIndicatorToHref(tab.href)}
						className={cn(
							"pb-2 px-2 text-sm font-medium transition-colors duration-150",
							active ? "text-primary" : "text-muted-foreground hover:text-primary",
						)}
					>
						{t(settingsStringKey(tab.label) as never)}
					</Link>
				);
			})}
		</nav>
	);
}
