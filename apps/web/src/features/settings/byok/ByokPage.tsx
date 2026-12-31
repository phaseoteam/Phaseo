import ByokContent from "./ByokContent";
import { getTranslations } from "@/i18n/server";
export async function getByokMetadata() {
	const t = await getTranslations("SettingsUI");
	return { title: `${t("headers.byok")} - ${t("headers.settings")}` };
}
export default ByokContent;
