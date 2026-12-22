import { useTranslations } from "@/i18n/react";
import { useSuspenseQuery } from "@tanstack/react-query";
import { chatGatewayModelsQuery } from "@/features/chat/chat.queries";
import { SidebarProvider } from "@/components/ui/sidebar";
import { RealtimeRoom } from "@/components/(chat)/rooms/RealtimeRoom";

export default function ModelTryRealtime({ model }: { model: string }) {
	const t = useTranslations("Catalogue.modelTry");
	const { data } = useSuspenseQuery(chatGatewayModelsQuery());
	const models = data.filter(item => item.isAvailable && [item.modelId, item.selectorModelId, item.internalModelId].includes(model));
	if (!models.length) return <p role="alert" className="p-3 text-sm">{t("unavailable")}</p>;
	return <SidebarProvider contained defaultOpen={false} className="min-h-0 min-w-0 flex-1 overflow-auto">
		<RealtimeRoom models={models} pinnedModel={models[0].selectorModelId || model} />
	</SidebarProvider>;
}
