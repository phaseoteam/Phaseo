import { formatUsd } from "@phaseo/app-kit/format";
import { useTranslations } from "@/i18n/react";
import { useDisplayFormatters } from "@/components/providers/DisplayPreferencesProvider";

export function DisplayMoneyMessage({ messageKey, amount, currency = "USD" }: {
 messageKey: "spendMoreToThreshold" | "savingVsBasic" | "onlyAway" | "qualifyNextMonth" | "belowThreshold" | "maintainPricing" | "thisMonthAmount" | "perMonth" | "basicTierDescription" | "enterpriseTierDescription";
 amount: number;
 currency?: string;
}) {
 const t = useTranslations("SettingsUI.credits");
 const format = useDisplayFormatters();
 const formatted = currency.toUpperCase() === "USD" ? formatUsd(amount) : format.number(amount, { style: "currency", currency, maximumFractionDigits: 0, notation: "standard" });
 return <>{t(messageKey, { amount: formatted })}</>;
}
