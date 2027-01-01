import { Callout } from "@/components/ui/callout";
import { useTranslations } from "@/i18n/react";
import { formatRoomError, type RoomErrorTranslator } from "@/lib/chat/formatRoomError";

type RoomErrorNoticeProps = {
	error: string;
	className?: string;
};

export function RoomErrorNotice({ error, className }: RoomErrorNoticeProps) {
	const t = useTranslations("Product.chatRooms");
	const formatted = formatRoomError(error, t as unknown as RoomErrorTranslator);
	return (
		<Callout tone="critical" role="alert" title={formatted.title} className={className}>
			<div className="space-y-1">
				<div className="break-words">{formatted.message}</div>
				{formatted.hint ? <div className="break-words text-xs">{formatted.hint}</div> : null}
				{formatted.statusCode || formatted.generationId ? (
					<div className="flex flex-wrap gap-x-3 gap-y-1 text-xs">
						{formatted.statusCode ? <span>{`${t("status")} ${formatted.statusCode}`}</span> : null}
						{formatted.generationId ? <a href={`/settings/usage/logs/requests/${encodeURIComponent(formatted.generationId)}`} target="_blank" rel="noreferrer">{t("viewRequest")}</a> : null}
					</div>
				) : null}
			</div>
		</Callout>
	);
}
