import { useQuery } from "@tanstack/react-query";
import { Link } from "@/i18n/navigation";
import { useTranslations } from "@/i18n/react";
import { fetchAuthenticatedProviderCatalogPreviews } from "@/lib/query/providerCatalogPreviews";
import type {
	ProviderManagedCatalog,
	ProviderManagedCatalogModel,
} from "@/features/settings/account/providers/actions";
import { useDemo } from "./fakeProvider";

const reasons = {
	model_not_testable: "testInactive",
	provider_endpoint_missing: "testEndpoint",
	provider_adapter_missing: "testAdapter",
	provider_credentials_missing: "testCredentials",
	route_not_staged: "testRouteStaged",
} as const;
export function DeploymentReadiness({
	provider,
	model,
	tier,
	status,
}: {
	provider: string;
	model: ProviderManagedCatalogModel;
	tier: string;
	status?: ProviderManagedCatalog["model_states"][string];
}) {
	const t = useTranslations("SettingsUI.providerCatalogCopy");
	const demo = useDemo();
	const current = status?.deployments?.find((row) => row.tier === tier && row.upstream === model.provider_model_slug);
	const endpoints = demo
		? model.availability === "ready"
			? model.capabilities.map((c) => c.id)
			: []
		: (current?.capabilities ?? []);
	const { data } = useQuery({
		queryKey: ["provider-preview-readiness", provider],
		enabled: !demo && !endpoints.length && tier === "standard",
		queryFn: ({ signal }) => fetchAuthenticatedProviderCatalogPreviews(provider, true, { signal }),
		gcTime: 0,
		retry: false,
	});
	const preview =
		!demo &&
		tier === "standard" &&
		data?.find(
			(p) =>
				p.provider_slug === provider && p.model_id === model.id && p.provider_model_slug === model.provider_model_slug,
		);
	return (
		<div className="flex flex-wrap items-center gap-x-5 gap-y-2 rounded-lg bg-muted/50 p-3 text-sm">
			<span>
				{t("endpoints")} · {endpoints.length ? endpoints.join(", ") : t("notActive")}
			</span>
			{!demo && endpoints.length > 0 && (
				<Link
					className="font-medium text-primary hover:underline"
					href={"/settings/provider/hub?" + new URLSearchParams({ provider, model: model.id, tier })}
				>
					{t("route")}
				</Link>
			)}
			{!endpoints.length &&
				preview &&
				(preview.can_test ? (
					<Link
						className="font-medium text-primary hover:underline"
						href={"/chat?model=" + encodeURIComponent(provider + ":" + preview.model_id)}
					>
						{t("testModel")}
					</Link>
				) : (
					<span className="text-xs text-muted-foreground">
						{t(preview.test_blocked_reason ? reasons[preview.test_blocked_reason] : "testRoute")}
					</span>
				))}
		</div>
	);
}
