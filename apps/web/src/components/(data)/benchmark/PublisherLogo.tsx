import { publisherInitial, publisherLogo } from "@/lib/benchmarks/publisherLogos";
import { cn } from "@/lib/utils";

const SIZES = { sm: "size-5 p-0.5 text-[10px]", md: "size-7 p-1 text-xs" } as const;

/**
 * A benchmark publisher's logo on a small white tile, so dark marks stay visible in dark mode. Publishers without a
 * logo get their initial. Decorative: the publisher's name is always shown beside it.
 */
export function PublisherLogo({ publisher, size = "sm", className }: { publisher: string; size?: keyof typeof SIZES; className?: string }) {
	const src = publisherLogo(publisher);
	return (
		<span aria-hidden className={cn("inline-flex shrink-0 items-center justify-center rounded-md bg-white ring-1 ring-border", SIZES[size], className)}>
			{src ? <img src={src} alt="" loading="lazy" decoding="async" className="size-full object-contain" /> : <span className="font-semibold text-neutral-600">{publisherInitial(publisher)}</span>}
		</span>
	);
}
