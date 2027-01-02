import { useEffect, useState, type ReactNode } from "react";
import { useTranslations } from "@/i18n/react";
import { ArrowUpRight } from "lucide-react";
import { useInitialChatAuth } from "@/components/(chat)/ChatAuthProvider";
import type { ChatRoomId } from "@/lib/chat/rooms";
import { CHAT_ROOM_LABEL_KEYS } from "@/lib/chat/roomDirectory";

type RoomEmptyStateProps = {
	roomId?: ChatRoomId;
	title?: string;
	description: string;
	example?: string;
	modelHint?: ReactNode;
	suggestions: Array<{ label: string; prompt: string }>;
	onSelectPrompt: (prompt: string) => void;
	disabled?: boolean;
};

type DayPeriod = "morning" | "afternoon" | "evening";

function getDayPeriod(hour: number): DayPeriod {
	if (hour < 12) return "morning";
	if (hour < 18) return "afternoon";
	return "evening";
}

export function RoomEmptyState({
	roomId,
	title,
	description,
	example,
	modelHint,
	suggestions,
	onSelectPrompt,
	disabled = false,
}: RoomEmptyStateProps) {
	const initialAuth = useInitialChatAuth();
	const t = useTranslations("Product.chat");
	const tUi = useTranslations("Common.ui");
	const tRooms = useTranslations("Product.chatRooms");
	const [period, setPeriod] = useState<DayPeriod>("morning");

	useEffect(() => {
		setPeriod(getDayPeriod(new Date().getHours()));
	}, []);

	const displayName = initialAuth?.user?.displayName?.trim();
	const firstName = displayName?.split(/\s+/)[0] || undefined;
	const heading = title ?? (roomId ? tUi(`chatRooms.${CHAT_ROOM_LABEL_KEYS[roomId]}` as never) : undefined) ?? t("greeting", {
		period: t(period),
		name: firstName ? `, ${firstName}` : "",
	});

	return (
		<div className="mx-auto flex min-h-[320px] w-full max-w-3xl flex-1 items-center justify-center px-5 py-10 sm:px-8">
			<section className="w-full max-w-2xl">
				<div className="text-center">
					<h1 className="text-2xl font-semibold tracking-tight sm:text-3xl">
						{heading}
					</h1>
					<p className="mt-2 text-sm text-muted-foreground">{description}</p>
					{modelHint ? <div className="mt-3 text-sm text-muted-foreground">{modelHint}</div> : null}
				</div>

				{example ? (
					<div className="mt-8 rounded-md border border-border bg-card px-4 py-3 text-left">
						<p className="text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">
							{tRooms("roomDirectory.preview.exampleLabel")}
						</p>
						<p className="mt-1 text-sm">{example}</p>
					</div>
				) : null}

				{suggestions.length > 0 ? (
					<div className="mt-8 grid gap-2 sm:grid-cols-2">
						{suggestions.map((suggestion) => (
							<button
								key={suggestion.label}
								type="button"
								disabled={disabled}
								onClick={() => onSelectPrompt(suggestion.prompt)}
								className="group flex min-h-12 items-center justify-between gap-3 rounded-md border border-border bg-card px-3 py-2.5 text-left text-sm transition-colors hover:bg-muted/50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-default"
							>
								<span>{suggestion.label}</span>
								<ArrowUpRight className="h-4 w-4 shrink-0 text-muted-foreground transition-colors group-hover:text-foreground" />
							</button>
						))}
					</div>
				) : null}
			</section>
		</div>
	);
}
