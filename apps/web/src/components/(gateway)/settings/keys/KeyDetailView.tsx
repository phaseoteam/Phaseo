import { useTranslations } from "@/i18n/react";
import { DisplayDateTime } from "@/components/display/DisplayValue";
import { KeyUsageSummary } from "./KeyUsageSummary";
import { Link } from "@/i18n/navigation";
import { ArrowLeft } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { UserUsageChip } from "./UserUsageChip";
import { KeyUsageCharts } from "./KeyUsageCharts";
import { KeyNameHeading } from "./KeyNameHeading";
import KeySettingsForm from "@/components/(gateway)/settings/keys/KeySettingsForm";
import { KeyStorageLocationList } from "@/components/(gateway)/settings/keys/KeyStorageLocationPicker";
import { KeyPageActions } from "@/components/(gateway)/settings/keys/KeyPageActions";
import { type KeyDetailData } from "@/lib/fetchers/internal/fetchSettingsKeyDetail";


export function KeyDetailView({ data }: { data: KeyDetailData }) {
	const { key, usage } = data;
	const t = useTranslations("SettingsUI");
	const date = (value: string | null | undefined, empty: string) => value ? <DisplayDateTime value={value} /> : empty;
	const expired = key.expires_at && Date.parse(key.expires_at) <= data.observedAt;
	return <div className="min-w-0 space-y-8">
		<header className="flex flex-wrap items-center justify-between gap-4">
			<div className="flex min-w-0 items-center gap-4">
				<Button variant="ghost" size="icon" asChild><Link href="/settings/keys" aria-label={t("keyDetail.back")}><ArrowLeft className="size-4" /></Link></Button>
				<div className="min-w-0"><div className="flex flex-wrap items-center gap-3"><KeyNameHeading key={key.name} k={key} canManage={data.canManage} /><Badge variant="outline">{key.status === "revoked" || key.status === "compromised" ? t("labels.revoked") : expired ? t("labels.expired") : key.status === "active" ? t("labels.enabled") : t("labels.disabled")}</Badge></div><p className="mt-1 text-sm text-muted-foreground">{data.workspaceName ?? t("labels.workspace")} · {t("usageViewFilters.apiKey")}</p></div>
			</div>
			{data.canManage && <KeyPageActions k={key} />}
		</header>
		<section className="border-y border-border/60 py-5">
			<h2 className="mb-5 text-base font-semibold">{t("keyDetail.information")}</h2>
			<dl className="grid gap-6 text-sm sm:grid-cols-2 lg:grid-cols-3">
				{[
					[t("keyDetail.prefix"), `${key.prefix}…`], [t("teams.createdBy"), key.created_by ? <UserUsageChip userId={key.created_by} name={data.creatorName} avatarUrl={data.creatorAvatarUrl} workspaceId={key.workspace_id} currentUserId={data.currentUserId} canViewWorkspaceUsers={data.canManage} /> : t("teams.unknown")],
					[t("teams.created"), date(key.created_at, t("teams.unknown"))], [t("oauthDetail.lastUsed"), date(key.last_used_at ?? (String(usage?.last_used_at ?? "") || null), t("labels.never"))],
					[t("strings.Expires"), date(key.expires_at, t("labels.noExpiry"))], [t("keyStorage.storedIn"), key.storage_locations?.length ? <KeyStorageLocationList value={key.storage_locations} /> : t("keyStorage.notSet")], [t("keyDetail.keyId"), key.id],
				].map(([label, value]) => <div key={String(label)}><dt className="text-muted-foreground">{label}</dt><dd className="mt-1 break-all font-medium">{value}</dd></div>)}
			</dl>
		</section>
		<section className="space-y-4">
			<div className="flex flex-wrap items-center justify-between gap-3"><h2 className="text-base font-semibold">{t("teams.usage")}</h2><Button variant="outline" size="sm" asChild><Link href={`/settings/usage/logs?key=${encodeURIComponent(key.id)}&workspaceId=${encodeURIComponent(key.workspace_id)}`}>{t("keyDetail.viewLogs")}</Link></Button></div>
			<KeyUsageSummary usage={usage} limits={key} observedAt={data.observedAt} limitAlert={data.canManage ? { keyId: key.id, keyName: key.name } : undefined} />
			<p className="text-xs text-muted-foreground">{t("keyDetail.usagePeriod")} {t("keyDetail.projectionNote")}</p>
			<KeyUsageCharts chart={data.chart} />
		</section>
		<section className="space-y-4"><h2 className="text-base font-semibold">{t("headers.settings")}</h2>{data.canManage ? <KeySettingsForm key={JSON.stringify(key)} k={key} connections={data.connectionsAvailable ? { currentUserId: data.currentUserId ?? null } : null} /> : <p className="text-sm text-muted-foreground">{t("keyDetail.adminOnly")}</p>}</section>
	</div>;
}
