// The settings menu. Desktop: a rail of sections beside that section's pages. Phones: a bar above
// the page that says where you are and opens the same menu in a bottom sheet.
import { useLocale } from "@/i18n/react";
import { Link, usePathname } from "@/i18n/navigation";
import { Building2, ChevronDown, Search } from "lucide-react";
import { useMemo, useState } from "react";

import { ScrollArea } from "@/components/ui/scroll-area";
import { Drawer, DrawerContent, DrawerDescription, DrawerTitle, DrawerTrigger } from "@/components/ui/drawer";
import { cn } from "@/lib/utils";
import { getSettingsMessages } from "@/i18n/settings";
import { isPublicLocale, type PublicLocale } from "@/i18n/routing";

import { getActiveSettingsNav, getSettingsSections, type NavItem, type SettingsNavigationOptions, type SettingsSection } from "./Sidebar.config";
import { getSettingsMenuCopy, type SettingsMenuCopy } from "./Sidebar.labels";
import { searchSettingsPages } from "./Sidebar.search";

type MenuProps = SettingsNavigationOptions & { workspaceName?: string | null };

// Sits under the sticky site notice and header.
const STICKY_TOP = "top-[calc(var(--site-header-height,3.75rem)+var(--site-notice-height,0px)+1px)]";

function useSettingsMenu(options: SettingsNavigationOptions) {
	const locale = useLocale();
	const copy = useMemo(() => getSettingsMenuCopy(getSettingsMessages((isPublicLocale(locale) ? locale : "en-GB") as PublicLocale)), [locale]);
	const pathname = usePathname() ?? "";
	const sections = getSettingsSections(options);
	const active = getActiveSettingsNav(pathname, options);
	const ownerSection = active?.section ?? sections[0];
	// Picking a section only swaps the page list; it doesn't load a page. The choice belongs to the
	// URL it was made on, so following a link shows the new page's own section again.
	const [selection, setSelection] = useState<{ pathname: string; id: SettingsSection["id"] } | null>(null);
	const sectionId = selection?.pathname === pathname ? selection.id : ownerSection.id;
	const setSectionId = (id: SettingsSection["id"]) => setSelection({ pathname, id });
	const section = sections.find((s) => s.id === sectionId) ?? ownerSection;
	return { copy, pathname, sections, active, ownerSection, section, setSectionId };
}

function PageBadge({ badge, copy }: { badge: NavItem["badge"]; copy: SettingsMenuCopy }) {
	if (!badge) return null;
	return <span className="rounded-md border px-1.5 py-0.5 text-[10px] font-semibold leading-none text-muted-foreground">{copy.badge(badge)}</span>;
}

function PageRow({ item, copy, current, hint, onNavigate, size }: { item: NavItem; copy: SettingsMenuCopy; current: boolean; hint?: string; onNavigate?: () => void; size: "desktop" | "phone" }) {
	const Icon = item.icon;
	return (
		<Link
			href={item.href}
			onClick={onNavigate}
			aria-current={current ? "page" : undefined}
			className={cn(
				"flex w-full items-center rounded-md px-2 text-start outline-none transition-colors duration-150 ease-out focus-visible:ring-2 focus-visible:ring-ring/50",
				size === "desktop" ? "h-8 gap-2 text-[13px] hover:bg-muted" : "h-11 gap-2.5 text-sm active:bg-muted",
				current && "bg-muted font-semibold",
			)}
		>
			<Icon aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" />
			<span className="min-w-0 flex-1 truncate">{copy.page(item.labelKey)}</span>
			{hint ? <span className="shrink-0 text-[11px] text-muted-foreground">{hint}</span> : null}
			<PageBadge badge={item.badge} copy={copy} />
		</Link>
	);
}

function SearchBox({ value, onChange, copy }: { value: string; onChange: (value: string) => void; copy: SettingsMenuCopy }) {
	return (
		<div className="relative">
			<Search aria-hidden="true" className="pointer-events-none absolute start-2.5 top-2.5 size-4 text-muted-foreground" />
			<input
				type="search"
				value={value}
				aria-label={copy.searchPlaceholder}
				placeholder={copy.searchPlaceholder}
				onChange={(event) => onChange(event.target.value)}
				onKeyDown={(event) => { if (event.key === "Escape") { event.stopPropagation(); onChange(""); } }}
				className="h-9 w-full rounded-md border bg-background pe-2 ps-8 text-[13px] outline-none transition-shadow duration-150 ease-out focus:ring-2 focus:ring-ring/30"
			/>
		</div>
	);
}

/** Search results across every section, or the chosen section's grouped page list. */
function PageList({ menu, query, onNavigate, size, providerMode }: { menu: ReturnType<typeof useSettingsMenu>; query: string; onNavigate?: () => void; size: "desktop" | "phone"; providerMode: boolean }) {
	const { copy, sections, section, active, pathname } = menu;
	const current = active?.item.href;
	if (query.trim()) {
		const hits = searchSettingsPages(sections, query, {
			page: (item) => copy.page(item.labelKey),
			section: (s) => copy.title(s),
			heading: (key) => copy.heading(key),
		});
		if (!hits.length) return <p role="status" className="px-2 py-4 text-[13px] text-muted-foreground">{copy.noResults}</p>;
		return <>{hits.map(({ section: s, item }) => <PageRow key={item.href} item={item} copy={copy} current={current === item.href} hint={copy.section(s.id)} onNavigate={onNavigate} size={size} />)}</>;
	}
	return (
		<>
			{section.groups.map((group, index) => (
				<div key={group.headingKey ?? index} className={index > 0 && !group.headingKey ? "pt-2.5" : undefined}>
					{group.headingKey ? <div className="px-2 pb-1 pt-3.5 text-xs font-medium text-muted-foreground">{copy.heading(group.headingKey)}</div> : null}
					{group.items.map((item) => <PageRow key={item.href} item={item} copy={copy} current={current === item.href} onNavigate={onNavigate} size={size} />)}
				</div>
			))}
			{section.id === "you" && !providerMode ? (
				<div className="mt-3 border-t pt-3">
					<Link
						href="/settings/account/providers"
						onClick={onNavigate}
						aria-current={pathname === "/settings/account/providers" ? "page" : undefined}
						className={cn("flex w-full items-center gap-2 rounded-md px-2 text-muted-foreground outline-none transition-colors duration-150 ease-out hover:bg-muted hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/50", size === "desktop" ? "h-8 text-[13px]" : "h-11 text-sm")}
					>
						<Building2 aria-hidden="true" className="size-4 shrink-0" />
						<span className="truncate">{copy.becomeProvider}</span>
					</Link>
				</div>
			) : null}
		</>
	);
}

function SectionHeader({ menu, workspaceName, className }: { menu: ReturnType<typeof useSettingsMenu>; workspaceName?: string | null; className?: string }) {
	const { copy, section } = menu;
	const hint = section.scope === "personal" ? copy.youHint : section.scope === "workspace" ? workspaceName || copy.personalWorkspace : null;
	return (
		<div className={className}>
			<div className="text-[15px] font-semibold">{copy.title(section)}</div>
			{hint ? <div className="truncate text-xs text-muted-foreground" title={hint}>{hint}</div> : null}
		</div>
	);
}

function SectionButton({ section, selected, onSelect, copy, layout }: { section: SettingsSection; selected: boolean; onSelect: () => void; copy: SettingsMenuCopy; layout: "column" | "row" }) {
	const Icon = section.icon;
	return (
		<button
			type="button"
			onClick={onSelect}
			aria-pressed={selected}
			className={cn(
				"flex flex-col items-center gap-1 rounded-lg pb-1.5 pt-2 font-medium leading-tight text-muted-foreground outline-none transition-colors duration-150 ease-out focus-visible:ring-2 focus-visible:ring-ring/50",
				layout === "column" ? "w-16 px-0.5 text-[10.5px] hover:bg-muted hover:text-foreground" : "min-w-0 text-[10px] tracking-tight active:bg-muted",
				selected && "bg-sky-50 text-sky-700 hover:bg-sky-50 hover:text-sky-700 dark:bg-sky-950 dark:text-sky-300 dark:hover:bg-sky-950 dark:hover:text-sky-300",
			)}
		>
			<Icon aria-hidden="true" className={layout === "column" ? "size-[18px]" : "size-5"} />
			{/* The phone row is a 7-column grid; labels may run into the cell padding rather than truncate. */}
			<span className={layout === "column" ? "max-w-full truncate" : "whitespace-nowrap"}>{copy.section(section.id)}</span>
		</button>
	);
}

/** Desktop menu: the section rail and the chosen section's pages. Hidden below `lg`. */
export default function SettingsSidebar({ workspaceName, ...options }: MenuProps) {
	const menu = useSettingsMenu(options);
	const [query, setQuery] = useState("");
	const { copy, sections, section, setSectionId } = menu;
	return (
		<div className={cn("sticky hidden h-[calc(100dvh-var(--site-header-height,3.75rem)-var(--site-notice-height,0px)-1px)] shrink-0 self-start lg:flex", STICKY_TOP)}>
			<nav aria-label={copy.sectionsLabel} className="flex w-[76px] flex-col items-center gap-0.5 overflow-y-auto border-e bg-sidebar py-2.5">
				{sections.map((s, index) => (
					<div key={s.id} className="contents">
						{index === 1 ? <div aria-hidden="true" className="my-1.5 h-px w-8 bg-border" /> : null}
						<SectionButton section={s} selected={s.id === section.id} onSelect={() => { setSectionId(s.id); setQuery(""); }} copy={copy} layout="column" />
					</div>
				))}
			</nav>
			<aside aria-label={copy.settings} className="flex w-[232px] flex-col border-e bg-background">
				<SectionHeader menu={menu} workspaceName={workspaceName} className="px-4 pb-2 pt-4" />
				<div className="px-2"><SearchBox value={query} onChange={setQuery} copy={copy} /></div>
				<ScrollArea className="min-h-0 flex-1">
					<nav aria-label={copy.title(section)} className="px-2 pb-6 pt-1">
						<PageList menu={menu} query={query} onNavigate={() => setQuery("")} size="desktop" providerMode={options.providerMode === true} />
					</nav>
				</ScrollArea>
			</aside>
		</div>
	);
}

/** Phone menu: a bar naming the current section and page; tapping it opens the menu as a sheet. */
export function SettingsMobileNav({ workspaceName, ...options }: MenuProps) {
	const menu = useSettingsMenu(options);
	const [open, setOpen] = useState(false);
	const [query, setQuery] = useState("");
	const { copy, sections, section, setSectionId, ownerSection, active } = menu;
	const OwnerIcon = ownerSection.icon;
	const close = () => { setOpen(false); setQuery(""); };
	return (
		// `!` margins: the settings content wrapper centres its children with `mx-auto`.
		<div className={cn("sticky z-10 !-mx-4 -mt-5 mb-5 border-b bg-background/95 px-4 py-2 backdrop-blur sm:!-mx-5 sm:px-5 lg:hidden", STICKY_TOP)}>
			<Drawer open={open} onOpenChange={(next) => { setOpen(next); if (!next) setQuery(""); }}>
				{/* A registered trigger, so closing the sheet returns keyboard focus to this button. */}
				<DrawerTrigger asChild>
					<button
						type="button"
						aria-haspopup="dialog"
						aria-label={copy.openMenu}
						onClick={() => setSectionId(ownerSection.id)}
						className="flex h-10 w-full items-center gap-2.5 rounded-md border bg-background px-3 text-start text-sm outline-none transition-colors duration-150 ease-out focus-visible:ring-2 focus-visible:ring-ring/50 active:bg-muted"
					>
						<OwnerIcon aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" />
						<span className="shrink-0 text-muted-foreground">{copy.section(ownerSection.id)}</span>
						<span aria-hidden="true" className="text-muted-foreground/50">/</span>
						<span className="min-w-0 flex-1 truncate font-medium">{active ? copy.page(active.item.labelKey) : copy.settings}</span>
						<ChevronDown aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" />
					</button>
				</DrawerTrigger>
				<DrawerContent className="h-[80dvh] max-h-[80dvh]">
					<DrawerTitle className="sr-only">{copy.settings}</DrawerTitle>
					<DrawerDescription className="sr-only">{copy.menuDescription}</DrawerDescription>
					<nav aria-label={copy.sectionsLabel} className="grid shrink-0 gap-0.5 border-b px-2 pb-2.5 pt-3" style={{ gridTemplateColumns: `repeat(${sections.length}, minmax(0, 1fr))` }}>
						{sections.map((s) => (
							<SectionButton key={s.id} section={s} selected={s.id === section.id} onSelect={() => { setSectionId(s.id); setQuery(""); }} copy={copy} layout="row" />
						))}
					</nav>
					<div className="px-3 pt-3"><SearchBox value={query} onChange={setQuery} copy={copy} /></div>
					<ScrollArea className="min-h-0 flex-1">
						<div className="px-3 pb-[calc(1.5rem+env(safe-area-inset-bottom))] pt-1">
							{query.trim() ? null : <SectionHeader menu={menu} workspaceName={workspaceName} className="px-2 pb-1 pt-3" />}
							<nav aria-label={copy.title(section)}>
								<PageList menu={menu} query={query} onNavigate={close} size="phone" providerMode={options.providerMode === true} />
							</nav>
						</div>
					</ScrollArea>
				</DrawerContent>
			</Drawer>
		</div>
	);
}
