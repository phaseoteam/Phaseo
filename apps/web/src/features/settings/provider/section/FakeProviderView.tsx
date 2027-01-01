import { FakeChatActivity } from "./FakeChatActivity";
import ProviderIntegrationSummary from "@/components/(gateway)/settings/account/ProviderIntegrationSummary";
import { useRef, useState } from "react";
import { useLocale, useTranslations } from "@/i18n/react";
import { useBlocker } from "@tanstack/react-router";
import { ProviderProfile } from "./ProviderProfile";
import { Link, useRouter } from "@/i18n/navigation";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import ProviderCatalogManager from "@/components/(gateway)/settings/account/ProviderCatalogManager";
import { createDemo, DemoContext, demoReport, demoTransition, type DemoAction } from "./fakeProvider";
import { demoSlug } from "./providerDraft";
import { HubDashboard, Picker } from "./ProviderHub";
import { FakeProviderRequest } from "./FakeProviderRequest";
import { Opportunities } from "./Opportunities";

const demoHub = "/settings/provider/hub?demo=fake";

export function FakeProvider({ section, add, initialModel }: { section: string; initialModel?: string | null; add?: string | null }) {
	const router = useRouter();
	const [state, setState] = useState(() => createDemo(Date.now(), initialModel));
	const current = useRef(state);
	const [selection, select] = useState(initialModel ?? "");
	const [service, setService] = useState("standard");
	const integrations = section === "integrations";
	const editing = section === "models";
	const [reset, setReset] = useState(0);
	const [dirty, setDirty] = useState(false);
	const t = useTranslations("SettingsUI.providerDashboard.hub");
	const test = useTranslations("SettingsUI.providerDashboard.hub.requestTest");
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
	function openEditor(id: string) {
		const params = new URLSearchParams({ demo: "fake", add: id });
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
					<div className="flex flex-wrap items-center gap-2 max-sm:[&>button]:min-h-9 max-sm:[&>button]:px-2 max-sm:[&>button]:text-xs">
						{!editing && (
							<>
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
										setReset(n => n + 1);
										if (section !== "hub") router.push(demoHub);
										select("");
										setService("standard");
									}}
								>
									{t("reset")}
								</Button>
							</>
						)}
						<time className="w-full text-xs text-muted-foreground sm:w-auto">{new Date(state.now).toLocaleString(locale)}</time>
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
						<FakeChatActivity />
						{model && tier && report && (
							<>
								<div className="grid grid-cols-1 items-end gap-4 md:grid-cols-2">
									<Picker
										label={t("model")}
										options={models.map((m) => ({ id: m.id }))}
										value={model.id}
										onChange={(id) => {
											select(id);
											setService("standard");
										}}
									/>
									<form className="flex min-w-0 items-end gap-2" onSubmit={(e) => {
										e.preventDefault();
										const id = String(new FormData(e.currentTarget).get("model") ?? "").trim();
										if (!id || id === "__proto__") return;
										apply({ kind: "simulate", model: id });
										select(id);
										setService("standard");
										e.currentTarget.reset();
									}}>
										<label className="flex min-w-0 flex-1 flex-col gap-1.5 text-xs font-medium text-muted-foreground">
											{test("model")}
											<Input className="max-sm:min-h-10" name="model" placeholder="lab/model" maxLength={500} required />
										</label>
										<Button className="max-sm:min-h-10" variant="outline" type="submit">{test("useModel")}</Button>
									</form>
								</div>
								<FakeProviderRequest
									key={JSON.stringify([model.id, tier.tier, state.incident, reset])}
									model={model.id}
									upstream={model.service_tiers?.find(row => row.service_tier === tier.tier)?.provider_model_slug ?? model.provider_model_slug}
									tier={tier}
									incident={state.incident}
									experiment={tier.tier === "standard" ? report.experiment : undefined}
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
