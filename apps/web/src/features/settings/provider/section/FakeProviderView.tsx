import ProviderIntegrationSummary from "@/components/(gateway)/settings/account/ProviderIntegrationSummary";
import { useRef, useState } from "react";
import { useLocale, useTranslations } from "@/i18n/react";
import { useBlocker } from "@tanstack/react-router";
import { ProviderProfile } from "./ProviderProfile";
import { Link, useRouter } from "@/i18n/navigation";
import { Button } from "@/components/ui/button";
import ProviderCatalogManager from "@/components/(gateway)/settings/account/ProviderCatalogManager";
import { createDemo, DemoContext, demoReport, demoTransition, type DemoAction } from "./fakeProvider";
import { demoSlug } from "./providerDraft";
import { HubDashboard, Picker } from "./ProviderHub";
import { Opportunities } from "./Opportunities";

const demoHub = "/settings/provider/hub?demo=fake";

export function FakeProvider({ section, add }: { section: string; add?: string | null }) {
	const router = useRouter();
	const [state, setState] = useState(() => createDemo());
	const current = useRef(state);
	const [selection, select] = useState("");
	const [service, setService] = useState("standard");
	const integrations = section === "integrations";
	const general = useTranslations("SettingsUI.internalMainCopy");
	const editing = section === "models";
	const [dirty, setDirty] = useState(false);
	const t = useTranslations("SettingsUI.providerDashboard.hub");
	const c = useTranslations("SettingsUI.providerCatalogCopy");
	const locale = useLocale();
	function apply(action: DemoAction) {
		current.current = demoTransition(current.current, action);
		setState(current.current);
		return current.current;
	}
	useBlocker({
		disabled: !editing || !dirty,
		shouldBlockFn: () => !window.confirm(c("discardUnsavedChanges")),
	});
	function openEditor(id = "") {
		const params = new URLSearchParams({ demo: "fake" });
		if (id) params.set("add", id);
		router.push("/settings/provider/models?" + params);
	}
	const models = state.catalog.models;
	const model = models.find((row) => row.id === selection) ?? models[0];
	const report = model && demoReport(state, model);
	const tier = report?.tiers.find((row) => row.tier === service) ?? report?.tiers[0];
	return (
		<DemoContext.Provider value={{ state, apply }}>
			<div className="w-full max-w-6xl space-y-6">
				<header className="space-y-3 rounded-xl border border-primary/30 bg-primary/5 p-4">
					<div className="flex flex-wrap items-center justify-between gap-3">
						<h1 className="text-xl font-semibold">Fake Provider</h1>
						<Link className="text-sm font-medium underline" href="/settings/provider/hub">
							{t("exitDemo")}
						</Link>
					</div>
					<p className="text-sm">{t("sandbox")}</p>
					<div className="flex flex-wrap items-center gap-2">
						<Button size="sm" onClick={() => editing ? router.push(demoHub) : openEditor()}>
							{editing ? t("title") : c("models")}
						</Button>
						{!editing && (
							<>
								<Button size="sm" variant="outline" onClick={() => router.push(integrations ? demoHub : "/settings/provider/integrations?demo=fake")}>
									{integrations ? t("title") : general("integrations")}
								</Button>
								<Button size="sm" variant="outline" onClick={() => apply({ kind: "incident" })}>
									{t(state.incident ? "recover" : "incident")}
								</Button>
								<Button size="sm" variant="outline" onClick={() => apply({ kind: "advance" })}>
									+ {t("hours", { n: 1 })}
								</Button>
								<Button
									size="sm"
									variant="ghost"
									onClick={() => {
										apply({ kind: "reset" });
										if (section !== "hub") router.push(demoHub);
										select("");
										setService("standard");
									}}
								>
									{t("reset")}
								</Button>
							</>
						)}
						<time className="text-xs text-muted-foreground">{new Date(state.now).toLocaleString(locale)}</time>
					</div>
				</header>
				{section === "review" ? (
					<ProviderProfile
						provider={{
							provider_slug: demoSlug,
							name: "Fake Provider",
							provider_approval_status: "approved",
							website_url: "https://fake-provider.invalid",
							role: "owner",
							verified_at: state.catalog.source.last_success_at,
						}}
					/>
				) : integrations ? (
					<ProviderIntegrationSummary
						canManage
						source={{
							provider_slug: demoSlug,
							status: "active",
							delivery_mode: "webhook_and_polling",
							catalog_url: "https://fake-provider.invalid/models",
							webhookUrl: "https://phaseo.invalid/fake-provider",
							webhookConfigured: state.webhooks > 0,
							last_success_at: state.catalog.source.last_success_at,
							last_polled_at: null,
							last_catalog_sha256: null,
							consecutive_failures: state.incident ? 1 : 0,
							last_error: state.incident ? "offline" : null,
							etag: null,
							last_modified: null,
							next_poll_at: new Date(state.now + 3600000).toISOString(),
						}}
					/>
				) : editing ? (
					<ProviderCatalogManager
						providers={[{ provider_slug: demoSlug, role: "owner", status: "active", canManageCatalog: true }]}
						initial={{ model: model?.id, tier: service, add }}
						onDirtyChange={setDirty}
					/>
				) : (
					<>
						{model && tier && report && (
							<>
								<Picker
									label={t("model")}
									options={models.map((m) => ({ id: m.id }))}
									value={model.id}
									onChange={(id) => {
										select(id);
										setService("standard");
									}}
								/>
								<HubDashboard
									key={[model.id, tier.tier, state.revision].join(":")}
									offer={{ slug: demoSlug, model: model.id }}
									report={report}
									tier={tier}
									onTier={setService}
								/>
							</>
						)}
						<Opportunities slug={demoSlug} existing={models.map((m) => m.id)} onAdd={openEditor} />
					</>
				)}
			</div>
		</DemoContext.Provider>
	);
}
