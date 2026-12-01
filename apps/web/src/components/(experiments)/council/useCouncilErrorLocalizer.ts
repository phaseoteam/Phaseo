// Hook that turns Council error messages into translated text.
import { useTranslations } from "@/i18n/react";

export function useCouncilErrorLocalizer() {
	const t = useTranslations("Product.experimentsCouncil");
	const chatT = useTranslations("Product.chat");
	const localizeCouncilError = (message: string | null | undefined) => {
		const statusMatch = message?.match(/^Request failed \((\d+)\)\.$/);
		if (statusMatch?.[1]) {
			return t("requestFailedWithStatus", { status: statusMatch[1] });
		}
		switch (message) {
			case "Insufficient source quorum.":
				return t("synthesisQuorumError");
			case "One or more source models failed.":
				return t("sourceModelsFailed");
			case "Request failed.":
				return chatT("requestFailed");
			default:
				return message ?? null;
		}
	};
	return localizeCouncilError;
}
