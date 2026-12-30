import { Link, useRouter } from "@/i18n/navigation";
import { useTranslations } from "@/i18n/react";
import { ArrowUpRight, ChevronRight } from "lucide-react";
import { Logo } from "@/components/Logo";
import { MAX_BYOK_KEYS_PER_PROVIDER } from "@/lib/byok/constants";

import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { useState, type ReactNode } from "react";
import type { ByokProvider, ByokKeyEntry } from "@/lib/fetchers/internal/settingsTypes";

function Hint({ label, children, className }: { label: string; children: ReactNode; className: string }) {
	const [open, setOpen] = useState(false);
	return (
		<Tooltip open={open} onOpenChange={setOpen}>
			<TooltipTrigger asChild>
				<button type="button" aria-label={label} className={"relative cursor-help " + className} onClick={() => setOpen(true)} onBlur={() => setOpen(false)}>
					{children}
				</button>
			</TooltipTrigger>
			<TooltipContent>{label}</TooltipContent>
		</Tooltip>
	);
}

export default function ByokProviderRow({ provider, entries }: { provider: ByokProvider; entries: ByokKeyEntry[] }) {
	const t = useTranslations("SettingsUI.finalSettingsCopy");
	const copy = useTranslations("SettingsUI.byokPageCopy");
	const router = useRouter();
	const priority = entries.filter(entry => entry.routingMode === "priority").length;
	const href = "/settings/byok/" + encodeURIComponent(provider.id);
	const canManage = provider.available || entries.length > 0;

	return (
		<div className="relative flex items-center justify-between gap-3 px-3 py-2.5 transition-colors has-[a]:hover:bg-muted/30">
			<div className="flex min-w-0 items-center gap-3">
				<Logo id={provider.id} alt="" width={28} height={28} className="size-7 shrink-0 object-contain" />
				<div className="min-w-0">
					<div className="flex items-center gap-1.5 text-sm font-medium">
						{canManage ? (
							<Link href={href} onMouseEnter={() => router.prefetch(href)} onFocus={() => router.prefetch(href)}
								className="truncate after:absolute after:inset-0 focus-visible:outline-none focus-visible:after:ring-2 focus-visible:after:ring-inset focus-visible:after:ring-ring">
								{provider.name}
							</Link>
						) : <span className="truncate">{provider.name}</span>}
						{provider.external && (
							<Hint label={copy("external")} className="inline-flex size-5 shrink-0 items-center justify-center rounded-md border border-violet-500/25 bg-violet-500/10 text-violet-700 dark:text-violet-300">
								<ArrowUpRight className="size-3" />
							</Hint>
						)}
					</div>
					<div className="text-xs text-muted-foreground">
						{entries.length > 0 && t("providerKeyCounts", { priority, fallback: entries.length - priority })}
						{provider.available && !entries.length && t("noKeysConfigured")}
						{!provider.available && (
							<Hint label={copy("reason")} className="block underline decoration-dotted underline-offset-2">{copy("byokUnavailable")}</Hint>
						)}
					</div>
				</div>
			</div>
			{canManage && (
				<div className="flex shrink-0 items-center gap-2 text-xs text-muted-foreground">
					<span className="tabular-nums">{entries.length}/{MAX_BYOK_KEYS_PER_PROVIDER}</span>
					<ChevronRight className="size-4" />
				</div>
			)}
		</div>
	);
}
