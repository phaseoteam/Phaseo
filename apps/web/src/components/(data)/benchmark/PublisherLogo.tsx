import { publisherInitial, publisherLogo } from "@/lib/benchmarks/publisherLogos";
import { cn } from "@/lib/utils";

const SIZES = { sm: "size-4 text-[10px]", md: "size-6 text-xs", lg: "size-12 text-xl" } as const;

/**
 * A benchmark publisher's logo, drawn on the page itself like lab logos. Dark marks invert or switch to their dark
 * file in dark mode. Publishers without a logo get their initial on a muted square. Decorative: the publisher's name
 * is always shown beside it.
 */
export function PublisherLogo({ publisher, size = "sm", className }: { publisher: string; size?: keyof typeof SIZES; className?: string }) {
	const logo = publisherLogo(publisher);
	if (!logo) {
		return (
			<span aria-hidden className={cn("inline-flex shrink-0 items-center justify-center rounded-md bg-muted font-semibold text-muted-foreground", SIZES[size], className)}>
				{publisherInitial(publisher)}
			</span>
		);
	}
	const image = "size-full object-contain";
	return (
		<span aria-hidden className={cn("inline-flex shrink-0 items-center justify-center", SIZES[size], className)}>
			{logo.dark ? (
				<>
					<img src={logo.src} alt="" loading="lazy" decoding="async" className={cn(image, "dark:hidden")} />
					<img src={logo.dark} alt="" loading="lazy" decoding="async" className={cn(image, "hidden dark:block")} />
				</>
			) : (
				<img src={logo.src} alt="" loading="lazy" decoding="async" className={cn(image, logo.invert && "dark:invert")} />
			)}
		</span>
	);
}
