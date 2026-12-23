import { DeploymentReadiness } from "@/features/settings/provider/section/DeploymentReadiness";
import { AddProviderModel } from "@/features/settings/provider/section/AddProviderModel";
import { useDemo } from "@/features/settings/provider/section/fakeProvider";
import { catalogDocument } from "@/features/settings/provider/section/providerDraft";
import { Empty, EmptyDescription, EmptyHeader, EmptyTitle } from "@/components/ui/empty";
import * as React from "react";
import { useLocale, useTranslations } from "@/i18n/react";
import { localizedProviderCatalogMessage } from "@/i18n/provider-catalog-messages";
import { useQueryClient } from "@tanstack/react-query";
import { invalidateAccountQueries } from "@/lib/query/invalidation";
import { ChevronDown, Plus, RefreshCw, Save, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Callout } from "@/components/ui/callout";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { SearchableSelect } from "@/components/ui/searchable-select";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { providerReleaseInstant } from "@/lib/providerReleaseTime";
import { nanosToUsd, usdToNanos } from "@/lib/providerPricing";
import ProviderCatalogTierControls from "./ProviderCatalogTierControls";
import ProviderCatalogChanges from "./ProviderCatalogChanges";
import ProviderCatalogCapabilities from "./ProviderCatalogCapabilities";
import ProviderRateLimitsEditor from "./ProviderRateLimitsEditor";
import {
	fetchProviderCatalogAction,
	fetchProviderCatalogVersionAction,
	updateProviderCatalogAction,
	validateProviderDraft,
	type ProviderManagedCatalog,
	type ProviderManagedCatalogModel,
} from "@/features/settings/account/providers/actions";

type ProviderLink = { provider_slug: string; role: string; status: "pending" | "active"; canManageCatalog?: boolean };
type Price = ProviderManagedCatalogModel["pricing"][number] & { amountDraft?: string; quantityDraft?: string };
type EditableModel = Omit<ProviderManagedCatalogModel, "pricing"> & {
	pricing: Price[];
	inputDraft?: string;
	outputDraft?: string;
};
type CatalogTranslator = ReturnType<typeof useTranslations<"SettingsUI">>;

const TIME_ZONES = ["UTC", "Europe/London", "Europe/Berlin", "America/New_York", "America/Chicago", "America/Denver", "America/Los_Angeles", "Asia/Kolkata", "Asia/Singapore", "Asia/Tokyo", "Australia/Sydney", "Pacific/Auckland"];


function browserTimeZone(): string {
	try { return Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC"; }
	catch { return "UTC"; }
}

function validTimeZone(value: string): boolean {
	try { new Intl.DateTimeFormat("en", { timeZone: value.trim() }).format(); return Boolean(value.trim()); }
	catch { return false; }
}

function localDateTime(value: string | null, timeZone: string): string {
	if (!value || !validTimeZone(timeZone)) return "";
	const date = new Date(value);
	if (Number.isNaN(date.getTime())) return "";
	const parts = Object.fromEntries(new Intl.DateTimeFormat("en-US", { timeZone, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).formatToParts(date).map((part) => [part.type, part.value]));
	return `${parts.year}-${parts.month}-${parts.day}T${parts.hour}:${parts.minute}`;
}

function releaseInstant(value: string, timeZone: string, previous: string | null, t: CatalogTranslator): string | null {
	if (!value) return null;
	const instant = providerReleaseInstant(value, timeZone);
	if (!instant) toast.error(t("providerCatalogCopy.invalidLocalTime"));
	return instant ?? previous;
}

function newPrice(direction: "input" | "output" | null, t: CatalogTranslator): Price {
	return {
		meter_key: direction ? `${direction}_text_tokens` : "",
		modality: "text", direction, unit: "token", unit_quantity: 1_000_000,
		price_nanos: 0, display_label: direction === "input" ? t("providerCatalogCopy.input") : direction === "output" ? t("providerCatalogCopy.output") : t("providerCatalogCopy.custom"),
		display_unit: t("providerCatalogCopy.tokens", {count: 1_000_000}), amountDraft: "",
	};
}

function moneyLabel(price: Price, t: CatalogTranslator): string {
	const label = price.direction === "input" ? t("providerCatalogCopy.input") : price.direction === "output" ? t("providerCatalogCopy.output") : price.display_label || t("providerCatalogCopy.customMeter");
	return price.conditions?.length ? `${label} (${conditionLabel(price)})` : label;
}

function conditionLabel(price: Price): string {
	return (price.conditions ?? []).map((condition) => `${condition.path} ${condition.op} ${Array.isArray(condition.value) ? condition.value.join(", ") : String(condition.value)}`).join("; ");
}

function Field({ label, htmlFor, children, className = "" }: { label: string; htmlFor: string; children: React.ReactNode; className?: string }) {
	return <div className={`space-y-2 ${className}`}><Label htmlFor={htmlFor}>{label}</Label>{children}</div>;
}

function Section({ title, description, children }: { title: string; description?: string; children: React.ReactNode }) {
	return <section className="grid gap-5 border-t border-border/70 py-6 lg:grid-cols-[170px_minmax(0,1fr)]"><div><h3 className="text-sm font-medium">{title}</h3>{description ? <p className="mt-1 text-xs leading-5 text-muted-foreground">{description}</p> : null}</div><div className="min-w-0">{children}</div></section>;
}

export default function ProviderCatalogManager({ providers, onDirtyChange, initial }: { initial?: { provider?: string | null; model?: string | null; tier?: string | null; add?: string | null }; providers: ProviderLink[]; onDirtyChange?: (dirty: boolean) => void }) {
	const t = useTranslations("SettingsUI");
	const locale = useLocale();
	const queryClient = useQueryClient();
	const demo = useDemo();
	const requested = React.useRef(initial);
	const availableProviders = providers.filter((provider) => provider.status === "active" || provider.status === "pending");
	const manageableProviders = availableProviders.filter((provider) => provider.canManageCatalog !== false);
	const [providerSlug, setProviderSlug] = React.useState(manageableProviders.find(p => p.provider_slug === initial?.provider)?.provider_slug ?? manageableProviders[0]?.provider_slug ?? "");
	const [adding, setAdding] = React.useState<string | null>(null);
	const [models, setModels] = React.useState<EditableModel[]>([]);
	const [selectedIndex, setSelectedIndex] = React.useState(0);
	const [activeTier, setActiveTier] = React.useState("standard");
	const [activePanel, setActivePanel] = React.useState<"details" | "pricing" | "release">("details");
	const [showModelList, setShowModelList] = React.useState(true);
	const [modelSearch, setModelSearch] = React.useState("");
	const [catalogInfo, setCatalogInfo] = React.useState<ProviderManagedCatalog | null>(null);
	const [source, setSource] = React.useState<ProviderManagedCatalog["source"] | null>(null);
	const [latestRun, setLatestRun] = React.useState<ProviderManagedCatalog["latest_run"]>(null);
	const browserZone = React.useSyncExternalStore(() => () => {}, browserTimeZone, () => "UTC");
	const [timeZone, setTimeZone] = React.useState<string | null>(null);
	const [loading, setLoading] = React.useState(false);
	const [loadError, setLoadError] = React.useState<string | null>(null);
	const [saving, setSaving] = React.useState(false);
	const [validationIssues, setValidationIssues] = React.useState<Array<{path:string;message:string}>>([]);
	const [dirty, setDirty] = React.useState(false);
	const [rateLimitsDirty, setRateLimitsDirty] = React.useState(false);
	// Each full load resets the rate limit editor, so a reload discards its unsaved edits too.
	// Other limit changes (such as a feed sync after a catalog save) keep its draft.
	const [catalogLoads, setCatalogLoads] = React.useState(0);
	const [stale, setStale] = React.useState(false);
	const unsavedChanges = dirty || rateLimitsDirty;
	React.useEffect(() => { onDirtyChange?.(unsavedChanges); }, [unsavedChanges, onDirtyChange]);
	const requestVersion = React.useRef(0);
	const chosenZone = timeZone ?? browserZone;
	const zoneValid = validTimeZone(chosenZone);
	const zone = zoneValid ? chosenZone.trim() : "UTC";
	const catalogVersion = source?.catalog_version;
	const td = useTranslations("SettingsUI.providerDashboard");
	const selectedBase = models[selectedIndex];
	const selectedTier = selectedBase?.service_tiers?.find((tier) => tier.service_tier === activeTier)
		?? selectedBase?.service_tiers?.find((tier) => tier.service_tier === "standard");
	const selected = selectedTier ? { ...selectedBase, pricing: selectedTier.pricing as Price[], provider_model_slug: selectedTier.provider_model_slug, availability: selectedTier.availability ?? selectedBase.availability } : selectedBase;
	const availabilityLabel = (value: string) => t.has(("identity.availability." + value) as never) ? t(("identity.availability." + value) as never) : t("identity.availability.other");
	const routeStatusLabel = (value?: string) => value === "unknown" ? t("identity.unknown") : value && t.has(("identity.routeStatus." + value) as never) ? t(("identity.routeStatus." + value) as never) : t("providerCatalogCopy.notActive");
	const reviewStatusLabel = (value: string) => t.has(("identity.reviewStatus." + value) as never) ? t(("identity.reviewStatus." + value) as never) : t("identity.reviewStatus.other");

	async function loadCatalog(slug: string) {
		if (!slug) return;
		const request = ++requestVersion.current;
		setLoading(true);
		setLoadError(null);
		try {
			const result = demo?.state.catalog ?? await fetchProviderCatalogAction({ data: slug });
			if (request !== requestVersion.current) return;
			setValidationIssues([]);
			setModels(result.models ?? []);
			const focus = requested.current;
			if (focus?.add && (focus.provider === slug || demo) && !result.models.some(model => model.id === focus.add)) {
				setAdding(focus.add);
			}
			const index = result.models.findIndex(model => model.id === focus?.model);
			setSelectedIndex(current => index >= 0 ? index : Math.min(current, Math.max(result.models.length - 1, 0)));
			if (index >= 0) setActiveTier(focus?.tier ?? "standard");
			requested.current = undefined;
			setSource(result.source);
			setCatalogInfo(result);
			setLatestRun(result.latest_run);
			setDirty(false);
			setStale(false);
			setCatalogLoads((count) => count + 1);
		} catch (error) {
			if (request !== requestVersion.current) return;
			setLoadError(t("providerCatalogCopy.loadFailed"));
			toast.error(error instanceof Error ? localizedProviderCatalogMessage(error.message, t) : t("providerCatalogCopy.loadFailed"));
		} finally {
			if (request === requestVersion.current) setLoading(false);
		}
	}

	React.useEffect(() => {
		let active = true;
		queueMicrotask(() => { if (active) void loadCatalog(providerSlug); });
		return () => { active = false; requestVersion.current++; };
		// Provider changes are the only automatic full catalog load.
	}, [providerSlug]);

	React.useEffect(() => {
		if (demo || !catalogVersion || !providerSlug) return;
		let cancelled = false;
		const checkVersion = async () => {
			if (document.visibilityState !== "visible") return;
			try {
				const remote = await fetchProviderCatalogVersionAction({ data: providerSlug });
				if (!cancelled && remote.catalog_version !== catalogVersion) setStale(true);
			} catch { /* A failed check leaves the local draft untouched; saving still uses the server-side version guard. */ }
		};
		const timer = window.setInterval(() => void checkVersion(), 60_000);
		const onFocus = () => void checkVersion();
		window.addEventListener("focus", onFocus);
		return () => { cancelled = true; window.clearInterval(timer); window.removeEventListener("focus", onFocus); };
	}, [providerSlug, catalogVersion, demo]);

	function editModel(patch: Partial<EditableModel>) {
		setModels((current) => current.map((model, index) => {
			if (index !== selectedIndex) return model;
			if (!selectedTier) return { ...model, ...patch };
			const { pricing, provider_model_slug, availability, ...common } = patch;
			return { ...model, ...common, service_tiers: (common.service_tiers ?? model.service_tiers)?.map((tier) => tier.service_tier === selectedTier.service_tier ? {
				...tier, ...(pricing ? { pricing } : {}), ...(provider_model_slug !== undefined ? { provider_model_slug } : {}), ...(availability ? { availability } : {}),
			} : tier) };
		}));
		setDirty(true);
	}

	function editPrice(priceIndex: number, patch: Partial<Price>) {
		if (selected) editModel({ pricing: selected.pricing.map((price, pricePosition) => pricePosition === priceIndex ? { ...price, ...patch } : price) });
	}

	function addPrice(direction: "input" | "output" | null) {
		if (!selected) return;
		editModel({ pricing: [...selected.pricing, newPrice(direction, t)] });
	}

	function removePrice(priceIndex: number) {
		if (!selected) return;
		editModel({ pricing: selected.pricing.filter((_, index) => index !== priceIndex) });
	}

	function addModel(model: EditableModel) {
		setModels(current => [...current,model]);
		setSelectedIndex(models.length);
		setActiveTier("standard");
		setActivePanel("details");
		setShowModelList(false);
		setDirty(true);
		setAdding(null);
	}

	function removeModel() {
		if (!selected || !window.confirm(t("providerCatalogCopy.removeConfirm", {model: selected.name || selected.id}))) return;
		setModels((current) => current.filter((_, index) => index !== selectedIndex));
		setSelectedIndex((current) => Math.max(0, current - 1));
		setDirty(true);
	}

	async function saveCatalog(validateOnly = false) {
		if (!source || loading || saving || loadError || stale) return;
		if (!zoneValid) return toast.error(t("providerCatalogCopy.zoneRequired"));
		setSaving(true);
		try {
			const cleanPrice = ({ amountDraft, quantityDraft, ...price }: Price) => {
				const amount = usdToNanos(amountDraft ?? nanosToUsd(price.price_nanos));
				const quantity = Number(quantityDraft ?? price.unit_quantity);
				if (amount === null || !Number.isFinite(quantity) || quantity <= 0) throw new Error("provider_price_invalid");
				return { ...price, unit_quantity: quantity, price_nanos: amount };
			};
			const documentModels: ProviderManagedCatalogModel[] = models.map(({ pricing, inputDraft, outputDraft, ...model }) => ({
				...model,
				...(model.service_tiers ? { service_tiers: model.service_tiers.map((tier) => ({ ...tier, pricing: tier.pricing.map(cleanPrice) })) } : {}),
				pricing: pricing.map(({ amountDraft, quantityDraft, ...price }) => {
					const amount = usdToNanos(amountDraft ?? nanosToUsd(price.price_nanos));
					const quantity = Number(quantityDraft ?? price.unit_quantity);
					if (amount === null || !Number.isFinite(quantity) || quantity <= 0) throw new Error("provider_price_invalid");
					return { ...price, unit_quantity: quantity, price_nanos: amount };
				}),
				input_modalities: inputDraft === undefined ? model.input_modalities : inputDraft.split(",").map((value) => value.trim()).filter(Boolean),
				output_modalities: outputDraft === undefined ? model.output_modalities : outputDraft.split(",").map((value) => value.trim()).filter(Boolean),
			}));
			const document = catalogDocument(documentModels, catalogInfo?.catalog.schema_version);
			if (validateOnly) {
				if (demo) {
					if (!models.length || new Set(models.map(m=>m.id)).size !== models.length || documentModels.some(m=>!m.id || !m.provider_model_slug || !m.capabilities.length || !m.pricing.length)) return toast.error(td("hub.invalid"));
				} else {
					const check = await validateProviderDraft({data:{providerSlug,catalog:document}});
					setValidationIssues(check.issues);
					if (!check.ok) return;
				}
				toast.success(td("hub.validated"));
				return;
			}
			const result = demo ? { ...demo.apply({ kind: "catalog", models: documentModels }).catalog, ok: true as const, sync_warning: null }
				: await updateProviderCatalogAction({ data: { providerSlug, catalog: document, expectedUpdatedAt: source.catalog_version } });
			if (!result.ok) { setValidationIssues([...result.issues]); return; }
			setValidationIssues([]);
			if (!demo) await invalidateAccountQueries(queryClient);
			setModels(result.models ?? []);
			setSource(result.source);
			setCatalogInfo(result);
			setLatestRun(result.latest_run);
			setDirty(false);
			setStale(false);
			if (result.sync_warning) toast.warning(result.sync_warning);
			else toast.success(t("providerCatalogCopy.catalogSaved"));
		} catch (error) {
			if (error instanceof Error && /Catalog changed|409/.test(error.message)) setStale(true);
			toast.error(error instanceof Error && error.message === "provider_price_invalid" ? t("providerCatalogCopy.priceRequired") : error instanceof Error ? localizedProviderCatalogMessage(error.message, t) : t("providerCatalogCopy.saveFailed"));
		} finally { setSaving(false); }
	}

	async function revertField(field: string, modelId = selectedBase?.id) {
		if (demo || !source || !modelId || dirty || saving) return;
		setSaving(true);
		try {
			const result = await updateProviderCatalogAction({ data: { providerSlug, catalog: { revert: { modelId, field } }, expectedUpdatedAt: source.catalog_version } });
			if (!result.ok) { setValidationIssues(result.issues); return; }
			await loadCatalog(providerSlug);
		} catch (error) { toast.error(error instanceof Error ? error.message : td("revertFailed")); }
		finally { setSaving(false); }
	}

	async function switchToRemote() {
		if (demo || !source?.catalog_url || !window.confirm(t("providerCatalogCopy.remoteConfirm"))) return;
		setSaving(true);
		try {
			const result = await updateProviderCatalogAction({ data: { providerSlug, catalog: { mode: "remote" }, expectedUpdatedAt: source.catalog_version } });
			if (!result.ok) { setValidationIssues([...result.issues]); return; }
			await invalidateAccountQueries(queryClient);
			setValidationIssues([]);
			setModels(result.models ?? []);
			setSource(result.source);
			setCatalogInfo(result);
			setLatestRun(result.latest_run);
			setDirty(false);
			setStale(false);
			toast.success(t("providerCatalogCopy.remoteRestored"));
		} catch (error) { toast.error(error instanceof Error ? localizedProviderCatalogMessage(error.message, t) : t("providerCatalogCopy.restoreFailed")); }
		finally { setSaving(false); }
	}

	if (!availableProviders.length) return null;
	if (!manageableProviders.length) return <Empty className="rounded-xl border border-dashed border-border/80 p-8"><EmptyHeader><EmptyTitle>{t("providerCatalogCopy.approvalHeading")}</EmptyTitle><EmptyDescription>{t("providerCatalogCopy.approvalDescription")}</EmptyDescription></EmptyHeader></Empty>;
	return <section className="space-y-5">
		<div className="flex flex-wrap items-center justify-between gap-3 border-b border-border/70 pb-4">
			<div className="min-w-0"><h2 className="text-base font-semibold">{t("providerCatalogCopy.catalog")}</h2><p className="mt-0.5 truncate text-xs text-muted-foreground">{providerSlug}</p></div>
			<div className="flex items-center gap-2">
				{manageableProviders.length > 1 ? <Select value={providerSlug} disabled={loading || saving} onValueChange={(value) => { if (unsavedChanges && !window.confirm(t("providerCatalogCopy.discardUnsavedChanges"))) return; setSelectedIndex(0); setProviderSlug(value); }}><SelectTrigger aria-label={t("providerCatalogCopy.provider")} className="w-full"><SelectValue>{providerSlug}</SelectValue></SelectTrigger><SelectContent>{manageableProviders.map((provider) => <SelectItem key={provider.provider_slug} value={provider.provider_slug}>{provider.provider_slug}</SelectItem>)}</SelectContent></Select> : null}
				<Button type="button" variant="outline" size="sm" disabled={loading || saving} onClick={() => { if (!unsavedChanges || window.confirm(t("providerCatalogCopy.reloadConfirm"))) void loadCatalog(providerSlug); }}><RefreshCw className="mr-1.5 size-3.5" />{t("providerCatalogCopy.reload")}</Button>
			</div>
		</div>
		{stale ? <Callout tone="warning" role="alert"><p>{t("providerCatalogCopy.stale")}</p><Button className="mt-2" type="button" size="sm" variant="outline" onClick={() => { if (!unsavedChanges || window.confirm(t("providerCatalogCopy.latestConfirm"))) void loadCatalog(providerSlug); }}>{t("providerCatalogCopy.reloadLatest")}</Button></Callout> : null}
		{loadError ? <p role="alert" className="py-10 text-sm text-destructive">{loadError}</p> : null}
		{validationIssues.length ? <ul role="alert" className="space-y-1 text-sm text-destructive">{validationIssues.map((issue,index) => <li key={index}><code>{issue.path}</code>: {issue.message}</li>)}</ul> : null}
		{!source && !loadError ? <p className="py-10 text-sm text-muted-foreground">{t("providerCatalogCopy.loading")}</p> : null}
		{source ? <>
			{adding != null && <AddProviderModel initial={adding} slug={providerSlug} models={models} options={catalogInfo?.capability_options ?? {}} close={() => setAdding(null)} add={addModel} />}
			{source.refresh_requested ? <Callout tone="warning" role="status">{td("pendingSync")}</Callout> : null}
			<div className="flex flex-wrap items-end justify-between gap-4 text-xs text-muted-foreground"><div>{source.management_mode === "managed" ? t("providerCatalogCopy.managedInPhaseo") : t("providerCatalogCopy.remoteImported")}{latestRun ? ` · ${reviewStatusLabel(latestRun.review_status)}` : ""}{source.last_error ? <span className="ml-2 text-amber-600">{t("providerCatalogCopy.lastSync", {error: localizedProviderCatalogMessage(source.last_error, t)})}</span> : null}</div>{source.management_mode === "managed" && source.catalog_url ? <Button size="sm" variant="ghost" onClick={() => void switchToRemote()} disabled={saving}>{t("providerCatalogCopy.useRemote")}</Button> : null}</div>
			<div className="flex items-center justify-between gap-3 border-y border-border/70 py-2"><button type="button" aria-expanded={showModelList} onClick={() => setShowModelList((current) => !current)} className="flex items-center gap-2 text-sm font-medium hover:text-primary">{t("providerCatalogCopy.models")} <span className="text-muted-foreground">{models.length}</span><ChevronDown className={`size-4 text-muted-foreground transition-transform ${showModelList ? "rotate-180" : ""}`} /></button><Button type="button" size="sm" variant="outline" disabled={saving} onClick={() => setAdding("")}><Plus className="mr-1.5 size-3.5" />{t("providerCatalogCopy.addModel")}</Button></div>
			{showModelList ? <div className="space-y-3"><Input aria-label={td("searchModels")} placeholder={td("searchModels")} value={modelSearch} onChange={(event) => setModelSearch(event.target.value)} /><div className="max-h-80 overflow-auto rounded-lg border"><Table wrapInContainer={false} className="w-full text-left text-sm"><TableHeader className="sticky top-0 bg-muted"><TableRow className="hover:bg-transparent dark:hover:bg-transparent"><TableHead className="px-3 py-2">{t("providerCatalogCopy.models")}</TableHead><TableHead className="px-3 py-2">{t("providerCatalogCopy.availability")}</TableHead><TableHead className="px-3 py-2">{td("tiers")}</TableHead><TableHead className="px-3 py-2">{t("providerCatalogCopy.pricing")}</TableHead><TableHead className="px-3 py-2">{t("providerCatalogCopy.route")}</TableHead><TableHead className="px-3 py-2">{td("source")}</TableHead></TableRow></TableHeader><TableBody>{models.map((model, index) => ({ model, index })).filter(({model}) => (model.name + " " + model.id + " " + model.provider_model_slug).toLowerCase().includes(modelSearch.toLowerCase())).map(({ model, index }) => <TableRow key={index} className={selectedIndex === index ? "bg-primary/5" : undefined}><TableCell className="px-3 py-3"><button type="button" className="text-left hover:text-primary" aria-pressed={selectedIndex === index} onClick={() => { setActiveTier("standard"); setSelectedIndex(index); }}><span className="block font-medium">{model.name}</span><span className="block font-mono text-xs text-muted-foreground">{model.id}</span><span className="block text-xs text-muted-foreground">{model.provider_model_slug}</span></button></TableCell><TableCell className="px-3 py-3">{availabilityLabel(model.availability)}</TableCell><TableCell className="px-3 py-3"><code>{model.service_tiers?.map(tier => tier.service_tier).join(", ") || "standard"}</code></TableCell><TableCell className="px-3 py-3 text-xs">{model.pricing.slice(0, 2).map((price,index) => <span key={index} className="block whitespace-nowrap">{price.display_label} · $ {nanosToUsd(price.price_nanos)} / {price.display_unit}</span>)}</TableCell><TableCell className="px-3 py-3"><span className="block">{routeStatusLabel(catalogInfo?.model_states?.[model.id]?.route_projection_status)}</span>{catalogInfo?.model_states?.[model.id]?.route_projection_error === "provider_route_blocked" ? <span className="mt-1 block max-w-72 text-xs text-destructive">{td("routeBlocked")}</span> : catalogInfo?.model_states?.[model.id]?.decision_reason && catalogInfo.model_states[model.id].decision !== "approved" ? <span className="mt-1 block max-w-72 text-xs text-destructive">{localizedProviderCatalogMessage(catalogInfo.model_states[model.id].decision_reason!, t)}</span> : null}</TableCell><TableCell className="px-3 py-3">{Object.keys(catalogInfo?.overrides?.[model.id] ?? {}).length ? td("overrides") : source.management_mode === "remote" ? td("feed") : td("manual")}</TableCell></TableRow>)}</TableBody></Table></div></div> : null}
			{selectedBase && <ProviderCatalogTierControls model={selectedBase} activeTier={selectedTier?.service_tier ?? 'standard'} onSelect={setActiveTier} onChange={(service_tiers) => editModel({ service_tiers })} />}
			{catalogInfo && selected && !dirty && <DeploymentReadiness provider={providerSlug} model={selected} tier={selectedTier?.service_tier ?? "standard"} status={catalogInfo.model_states?.[selected.id]} />}
			{catalogInfo && !demo ? <ProviderCatalogChanges catalog={catalogInfo} modelId={selectedBase?.id ?? ""} disabled={dirty || saving || stale} onRevert={(field, modelId) => void revertField(field, modelId)} /> : null}
			{selected ? <div className="pt-2"><div className="flex items-center justify-between gap-3 pb-4"><div className="min-w-0"><h3 className="truncate text-lg font-semibold">{selected.name || t("providerCatalogCopy.untitled")}</h3><p className="truncate font-mono text-xs text-muted-foreground">{selected.id}</p></div><Button type="button" variant="ghost" size="sm" className="text-muted-foreground hover:text-destructive" onClick={removeModel}><Trash2 className="mr-1.5 size-3.5" />{t("providerCatalogCopy.remove")}</Button></div>
				<div role="tablist" aria-label={t("providerCatalogCopy.editor")} className="flex gap-6 border-b border-border/70">{(["details", "pricing", "release"] as const).map((panel) => <button key={panel} type="button" role="tab" aria-selected={activePanel === panel} onClick={() => setActivePanel(panel)} className={`-mb-px border-b-2 py-3 text-sm capitalize transition-colors ${activePanel === panel ? "border-primary text-foreground" : "border-transparent text-muted-foreground hover:text-foreground"}`}>{t(panel === "details" ? "strings.Details" : panel === "pricing" ? "providerCatalogCopy.pricing" : "providerCatalogCopy.release")}</button>)}</div>
				{activePanel === "details" ? <><Section title={t("providerCatalogCopy.identity")}><div className="grid gap-4 sm:grid-cols-2"><Field label={t("providerCatalogCopy.modelName")} htmlFor="catalog-model-name"><Input id="catalog-model-name" readOnly={!catalogInfo?.permissions?.can_edit_model_metadata} value={selected.name} onChange={(event) => editModel({ name: event.target.value })} /></Field><Field label={t("providerCatalogCopy.availability")} htmlFor="catalog-model-availability"><Select value={selected.availability} onValueChange={(value) => editModel({ availability: value as EditableModel["availability"] })}><SelectTrigger id="catalog-model-availability" className="w-full"><SelectValue>{availabilityLabel(selected.availability)}</SelectValue></SelectTrigger><SelectContent><SelectItem value="ready">{t("providerCatalogCopy.ready")}</SelectItem><SelectItem value="not_ready">{t("providerCatalogCopy.notReady")}</SelectItem><SelectItem value="degraded">{t("providerCatalogCopy.degraded")}</SelectItem><SelectItem value="deprecated">{t("providerCatalogCopy.deprecated")}</SelectItem><SelectItem value="retired">{t("providerCatalogCopy.retired")}</SelectItem></SelectContent></Select></Field><Field label={t("providerCatalogCopy.canonicalId")} htmlFor="catalog-model-id"><Input id="catalog-model-id" readOnly={!catalogInfo?.permissions?.can_edit_model_metadata && Boolean(catalogInfo?.models.some((model) => model.id === selected.id))} className="font-mono" value={selected.id} onChange={(event) => editModel({ id: event.target.value, ...(!catalogInfo?.permissions?.can_edit_model_metadata && !catalogInfo?.models.some((model) => model.id === selected.id) ? { name: event.target.value } : {}) })} placeholder="publisher/model" /></Field><Field label={t("providerCatalogCopy.providerModelID")} htmlFor="catalog-provider-model-id"><Input id="catalog-provider-model-id" className="font-mono" value={selected.provider_model_slug} onChange={(event) => editModel({ provider_model_slug: event.target.value })} /></Field><Field label={t("providerCatalogCopy.description")} htmlFor="catalog-model-description" className="sm:col-span-2"><Textarea id="catalog-model-description" readOnly={!catalogInfo?.permissions?.can_edit_model_metadata} value={selected.description ?? ""} onChange={(event) => editModel({ description: event.target.value || null })} /></Field></div></Section>
				<Section title={t("providerCatalogCopy.limits")}><div className="grid gap-4 sm:grid-cols-2"><Field label={t("providerCatalogCopy.inputModalities")} htmlFor="catalog-model-input"><Input id="catalog-model-input" readOnly={!catalogInfo?.permissions?.can_edit_model_metadata} value={selected.inputDraft ?? selected.input_modalities.join(", ")} onChange={(event) => editModel({ inputDraft: event.target.value })} /></Field><Field label={t("providerCatalogCopy.outputModalities")} htmlFor="catalog-model-output"><Input id="catalog-model-output" readOnly={!catalogInfo?.permissions?.can_edit_model_metadata} value={selected.outputDraft ?? selected.output_modalities.join(", ")} onChange={(event) => editModel({ outputDraft: event.target.value })} /></Field><Field label={t("providerCatalogCopy.contextLength")} htmlFor="catalog-model-context"><Input id="catalog-model-context" readOnly={!catalogInfo?.permissions?.can_edit_model_metadata} type="number" min="1" value={selected.context_length ?? ""} onChange={(event) => editModel({ context_length: event.target.value ? Number(event.target.value) : null })} /></Field><Field label={t("providerCatalogCopy.maxOutputTokens")} htmlFor="catalog-model-output-limit"><Input id="catalog-model-output-limit" readOnly={!catalogInfo?.permissions?.can_edit_model_metadata} type="number" min="1" value={selected.max_output_tokens ?? ""} onChange={(event) => editModel({ max_output_tokens: event.target.value ? Number(event.target.value) : null })} /></Field><Field label={t("providerCatalogCopy.capabilitiesAndParameters")} htmlFor="catalog-model-capabilities" className="sm:col-span-2"><ProviderCatalogCapabilities label={t("providerCatalogCopy.capabilitiesAndParameters")} value={selected.capabilities} options={catalogInfo?.capability_options ?? {}} disabled={loading || saving} onChange={(capabilities) => editModel({ capabilities })} /></Field></div></Section>
				</> : null}
				{activePanel === "release" ? <Section title={t("providerCatalogCopy.release")} description={t("providerCatalogCopy.zoneDescription")}><div className="grid gap-4 sm:grid-cols-2"><Field label={t("providerCatalogCopy.timezone")} htmlFor="catalog-timezone"><SearchableSelect id="catalog-timezone" label={t("providerCatalogCopy.timezone")} value={chosenZone} options={Array.from(new Set([browserZone, ...TIME_ZONES, ...(chosenZone ? [chosenZone] : [])])).map((value) => ({ value, label: value }))} onValueChange={setTimeZone} allowCustom triggerClassName={`min-h-8${zoneValid ? "" : " border-destructive"}`} />{!zoneValid ? <p className="text-xs text-destructive">{t("providerCatalogCopy.zoneInvalid")}</p> : null}</Field><Field label={t("providerCatalogCopy.availableFrom")} htmlFor="catalog-model-release"><Input id="catalog-model-release" readOnly={!catalogInfo?.permissions?.can_edit_model_metadata} type="datetime-local" value={localDateTime(selected.available_from, zone)} onChange={(event) => editModel({ available_from: releaseInstant(event.target.value, zone, selected.available_from, t) })} />{selected.available_from ? <p className="text-xs text-muted-foreground">{new Date(selected.available_from).toLocaleString(locale, { timeZone: zone })} · {selected.available_from} UTC</p> : null}</Field><Field label={t("providerCatalogCopy.deprecatedAt")} htmlFor="catalog-model-deprecated"><Input id="catalog-model-deprecated" readOnly={!catalogInfo?.permissions?.can_edit_model_metadata} type="datetime-local" value={localDateTime(selected.deprecated_at, zone)} onChange={(event) => editModel({ deprecated_at: releaseInstant(event.target.value, zone, selected.deprecated_at, t) })} /></Field><Field label={t("providerCatalogCopy.shutdownAt")} htmlFor="catalog-model-shutdown"><Input id="catalog-model-shutdown" readOnly={!catalogInfo?.permissions?.can_edit_model_metadata} type="datetime-local" value={localDateTime(selected.shutdown_at, zone)} onChange={(event) => editModel({ shutdown_at: releaseInstant(event.target.value, zone, selected.shutdown_at, t) })} /></Field></div></Section> : null}
				{activePanel === "pricing" ? <Section title={t("providerCatalogCopy.pricing")} description={t("providerCatalogCopy.pricingDescription")}><div className="space-y-6">{selected.pricing.map((price, priceIndex) => <div key={priceIndex} className="border-b border-border/70 pb-5 last:border-0 last:pb-0"><div className="mb-3 flex items-center justify-between gap-3"><h4 className="text-sm font-medium">{moneyLabel(price, t)} <span className="font-normal text-muted-foreground">· {t("providerCatalogCopy.perUnit", {unit: price.display_unit || (price.unit === "token" ? t("providerCatalogCopy.tokens", {count: price.unit_quantity}) : `${price.unit_quantity} ${price.unit}`)})}</span></h4><Button type="button" variant="ghost" size="sm" onClick={() => removePrice(priceIndex)} aria-label={t("providerCatalogCopy.removePrice", {label: moneyLabel(price, t)})}><Trash2 className="size-3.5" /></Button></div><div className="grid gap-4 sm:grid-cols-2"><Field label={t("providerCatalogCopy.priceUsd")} htmlFor={`price-amount-${priceIndex}`}><div className="relative"><span className="pointer-events-none absolute left-3 top-2 text-sm text-muted-foreground">$</span><Input id={`price-amount-${priceIndex}`} className="pl-7 tabular-nums" inputMode="decimal" value={price.amountDraft ?? nanosToUsd(price.price_nanos)} onChange={(event) => editPrice(priceIndex, { amountDraft: event.target.value })} placeholder="0.10" /></div></Field><Field label={t("providerCatalogCopy.meter")} htmlFor={`price-meter-${priceIndex}`}><Input id={`price-meter-${priceIndex}`} className="font-mono" value={price.meter_key} onChange={(event) => editPrice(priceIndex, { meter_key: event.target.value })} placeholder="input_text_tokens" /></Field></div><Collapsible className="mt-3"><CollapsibleTrigger className="group flex w-full cursor-pointer items-center gap-1 text-left text-xs text-muted-foreground hover:text-foreground">{t("providerCatalogCopy.meterDetails")}<ChevronDown className="size-3.5 transition-transform group-data-[panel-open]:rotate-180" /></CollapsibleTrigger><CollapsibleContent hiddenUntilFound className="mt-4 grid gap-4 sm:grid-cols-2"><Field label={t("providerCatalogCopy.direction")} htmlFor={`price-direction-${priceIndex}`}><Select value={price.direction ?? "other"} onValueChange={(value) => editPrice(priceIndex, { direction: value === "other" ? null : value })}><SelectTrigger id={`price-direction-${priceIndex}`} className="w-full"><SelectValue>{price.direction === "input" ? t("providerCatalogCopy.input") : price.direction === "output" ? t("providerCatalogCopy.output") : t("providerCatalogCopy.other")}</SelectValue></SelectTrigger><SelectContent><SelectItem value="other">{t("providerCatalogCopy.other")}</SelectItem><SelectItem value="input">{t("providerCatalogCopy.input")}</SelectItem><SelectItem value="output">{t("providerCatalogCopy.output")}</SelectItem></SelectContent></Select></Field><Field label={t("providerCatalogCopy.modality")} htmlFor={`price-modality-${priceIndex}`}><Input id={`price-modality-${priceIndex}`} value={price.modality} onChange={(event) => editPrice(priceIndex, { modality: event.target.value })} /></Field><Field label={t("providerCatalogCopy.unit")} htmlFor={`price-unit-${priceIndex}`}><Input id={`price-unit-${priceIndex}`} value={price.unit} onChange={(event) => editPrice(priceIndex, { unit: event.target.value })} /></Field><Field label={t("providerCatalogCopy.quantity")} htmlFor={`price-quantity-${priceIndex}`}><Input id={`price-quantity-${priceIndex}`} type="number" min="0.000001" value={price.quantityDraft ?? String(price.unit_quantity)} onChange={(event) => editPrice(priceIndex, { quantityDraft: event.target.value })} /></Field><Field label={t("providerCatalogCopy.displayName")} htmlFor={`price-label-${priceIndex}`}><Input id={`price-label-${priceIndex}`} value={price.display_label} onChange={(event) => editPrice(priceIndex, { display_label: event.target.value })} /></Field><Field label={t("providerCatalogCopy.displayUnit")} htmlFor={`price-display-unit-${priceIndex}`}><Input id={`price-display-unit-${priceIndex}`} value={price.display_unit} onChange={(event) => editPrice(priceIndex, { display_unit: event.target.value })} /></Field></CollapsibleContent></Collapsible></div>)}<div className="flex flex-wrap gap-2"><Button type="button" variant="outline" size="sm" onClick={() => addPrice("input")}><Plus className="mr-1 size-3.5" />{t("providerCatalogCopy.inputPrice")}</Button><Button type="button" variant="outline" size="sm" onClick={() => addPrice("output")}><Plus className="mr-1 size-3.5" />{t("providerCatalogCopy.outputPrice")}</Button><Button type="button" variant="ghost" size="sm" onClick={() => addPrice(null)}>{t("providerCatalogCopy.customMeter")}</Button></div></div></Section> : null}
			</div> : null}
			<div className="sticky bottom-0 z-10 -mx-1 flex flex-wrap items-center justify-between gap-3 border-t border-border bg-background/95 px-1 py-3 backdrop-blur-sm"><span className="text-xs text-muted-foreground">{stale ? t("providerCatalogCopy.reloadBeforeSaving") : dirty ? t("providerCatalogCopy.unsavedChanges") : t("providerCatalogCopy.saved")}</span><Button type="button" variant="outline" disabled={loading || saving || stale} onClick={()=>void saveCatalog(true)}>{td("hub.validate")}</Button><Button type="button" disabled={loading || saving || !dirty || stale} onClick={() => void saveCatalog()}><Save className="mr-1.5 size-3.5" />{saving ? t("providerCatalogCopy.saving") : t("providerCatalogCopy.saveCatalog")}</Button></div>
			{/* Only the selected provider's own limits: a failed switch keeps the previous catalog loaded. */}
			{catalogInfo?.rate_limits && catalogInfo.provider.provider_slug === providerSlug ? <ProviderRateLimitsEditor
				key={`${providerSlug}:${catalogLoads}`}
				providerSlug={providerSlug}
				rateLimits={catalogInfo.rate_limits}
				models={catalogInfo.models}
				managementMode={source.management_mode}
				disabled={loading}
				onDirtyChange={setRateLimitsDirty}
				onSaved={(rateLimits) => setCatalogInfo((current) => current ? { ...current, rate_limits: rateLimits } : current)}
			/> : null}
		</> : null}
	</section>;
}
