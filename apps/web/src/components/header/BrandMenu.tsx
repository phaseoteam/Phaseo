import { Moon, Sun } from "lucide-react";
import { useTheme } from "@/components/theme/ThemeProvider";
import { useTranslations } from "@/i18n/react";
import {
	cloneElement,
	type KeyboardEvent,
	type MouseEvent,
	type ReactElement,
	useState,
} from "react";
import { DropdownMenu, DropdownMenuContent, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";

import BrandMenuAssets from "./BrandMenuAssets";

type BrandMenuTriggerProps = {
	onContextMenu?: (event: MouseEvent) => void;
	onKeyDown?: (event: KeyboardEvent) => void;
};

export function BrandMenu({
	children,
}: {
	children: ReactElement<BrandMenuTriggerProps>;
}) {
	const { resolvedTheme } = useTheme();
	const [open, setOpen] = useState(false);
	const trigger = cloneElement(children, {
		onContextMenu: (event: MouseEvent) => {
			event.preventDefault();
			setOpen(true);
		},
		onKeyDown: (event: KeyboardEvent) => {
			if (event.key !== "ContextMenu" && !(event.shiftKey && event.key === "F10")) {
				return;
			}

			event.preventDefault();
			setOpen(true);
		},
	});

	return (
		<DropdownMenu
			open={open}
			onOpenChange={(nextOpen) => {
				if (!nextOpen) setOpen(false);
			}}
		>
			<DropdownMenuTrigger asChild nativeButton={false}>
				{trigger}
			</DropdownMenuTrigger>
			<DropdownMenuContent
				align="start"
				className="w-[min(22rem,calc(100vw-1rem))] rounded-xl p-2"
			>
				<BrandMenuContent
					initialTheme={resolvedTheme === "dark" ? "dark" : "light"}
				/>
			</DropdownMenuContent>
		</DropdownMenu>
	);
}

function BrandMenuContent({ initialTheme }: {
	initialTheme: "light" | "dark";
}) {
	const t = useTranslations("Site.brandMenu");
	const themeT = useTranslations("Common.theme");
	const [assetTheme, setAssetTheme] = useState(initialTheme);

	return (
		<>
			<div className="mb-1">
				<div
					className="inline-flex w-full items-center justify-center gap-1 rounded-md bg-zinc-100 p-0.5 dark:bg-zinc-900"
					role="group"
					aria-label={t("logoPreviewMode")}
				>
					<button
						type="button"
						aria-label={t("useLightLogo")}
						aria-pressed={assetTheme === "light"}
						onClick={() => setAssetTheme("light")}
						title={t("lightLogo")}
						className={`relative flex h-8 flex-1 items-center justify-center gap-1.5 rounded-md px-2 text-xs text-zinc-500 transition-colors focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-zinc-300 dark:text-zinc-400 dark:focus-visible:ring-zinc-700 ${assetTheme === "light" ? "bg-white text-zinc-950 shadow-xs dark:bg-zinc-800 dark:text-zinc-50" : "hover:bg-white hover:text-zinc-950 dark:hover:bg-zinc-800 dark:hover:text-zinc-50"}`}
					>
						<Sun className="h-4 w-4" aria-hidden="true" />
						{themeT("light")}
					</button>
					<button
						type="button"
						aria-label={t("useDarkLogo")}
						aria-pressed={assetTheme === "dark"}
						onClick={() => setAssetTheme("dark")}
						title={t("darkLogo")}
						className={`relative flex h-8 flex-1 items-center justify-center gap-1.5 rounded-md px-2 text-xs text-zinc-500 transition-colors focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-zinc-300 dark:text-zinc-400 dark:focus-visible:ring-zinc-700 ${assetTheme === "dark" ? "bg-white text-zinc-950 shadow-xs dark:bg-zinc-800 dark:text-zinc-50" : "hover:bg-white hover:text-zinc-950 dark:hover:bg-zinc-800 dark:hover:text-zinc-50"}`}
					>
						<Moon className="h-4 w-4" aria-hidden="true" />
						{themeT("dark")}
					</button>
				</div>
			</div>
			<BrandMenuAssets assetTheme={assetTheme} />
		</>
	);
}
