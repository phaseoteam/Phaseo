// Small labelled stat tile used in the realtime room.
import type { ReactNode } from "react";

export function StatCard({
	icon,
	label,
	children,
}: {
	icon: ReactNode;
	label: string;
	children: ReactNode;
}) {

	return (
		<div className="min-w-0 rounded-md border border-border bg-muted/20 px-3 py-3">
			<div className="flex items-center gap-2 text-xs text-muted-foreground">
				{icon}
				<span>{label}</span>
			</div>
			<div className="mt-2 min-h-7 text-lg font-semibold tabular-nums">
				{children}
			</div>
		</div>
	);
}
