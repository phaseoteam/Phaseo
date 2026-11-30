import { Skeleton } from "@/components/ui/skeleton";

/** The filter sidebar's loading state on the catalogue directory pages: `groups` headings, each with three rows. */
export function SidebarSkeleton({ groups }: { groups: number }) {
	return (
		<div className="space-y-4 px-4 py-2 pb-6">
			{Array.from({ length: groups }).map((_, index) => (
				<div key={index} className="space-y-2">
					<Skeleton className="h-4 w-32" />
					<div className="space-y-1.5">
						<Skeleton className="h-8 w-full rounded-md" />
						<Skeleton className="h-8 w-full rounded-md" />
						<Skeleton className="h-8 w-full rounded-md" />
					</div>
				</div>
			))}
		</div>
	);
}
