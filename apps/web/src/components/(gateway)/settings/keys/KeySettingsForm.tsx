import { useTranslations } from "@/i18n/react";
import React, { useMemo, useState } from "react";
import { useRouter } from "@/i18n/navigation";
import { useInvalidatePrivateSettings } from "../PrivateSettingsQuery";
import { toast } from "sonner";

import {
	updateApiKeyAction,
	type KeyLimitPayload,
} from "@/features/settings/keys/actions";
import { Button } from "@/components/ui/button";
import { SettingsFormActions } from "../SettingsFormActions";

import {
	InputGroup,
	InputGroupAddon,
	InputGroupInput,
	InputGroupText,
} from "@/components/ui/input-group";
import { Label } from "@/components/ui/label";
import { Separator } from "@/components/ui/separator";
import { Switch } from "@/components/ui/switch";
import { KeyIpAllowlistEditor, type KeyIpEntry } from "./KeyIpAllowlistEditor";
import { KeyStorageLocationPicker } from "./KeyStorageLocationPicker";

const NANOS_PER_USD = 1_000_000_000;

type LimitsForm = {
	dailyRequests: string;
	weeklyRequests: string;
	monthlyRequests: string;
	dailyCostUsd: string;
	weeklyCostUsd: string;
	monthlyCostUsd: string;
};

function formatPositiveNumber(value: unknown) {
	const number = Number(value ?? 0);
	return Number.isFinite(number) && number > 0 ? String(number) : "";
}

/** A cost limit in nanodollars as the dollar text its input field starts with: "12.5", or "" for none. */
function nanosToUsdInput(value: unknown) {
	const number = Number(value ?? 0);
	return Number.isFinite(number) && number > 0
		? String(number / NANOS_PER_USD)
		: "";
}

function initialLimits(key: any): LimitsForm {
	return {
		dailyRequests: formatPositiveNumber(key?.daily_limit_requests),
		weeklyRequests: formatPositiveNumber(key?.weekly_limit_requests),
		monthlyRequests: formatPositiveNumber(key?.monthly_limit_requests),
		dailyCostUsd: nanosToUsdInput(key?.daily_limit_cost_nanos),
		weeklyCostUsd: nanosToUsdInput(key?.weekly_limit_cost_nanos),
		monthlyCostUsd: nanosToUsdInput(key?.monthly_limit_cost_nanos),
	};
}

function parseInteger(value: string): number | null | undefined {
	if (!value.trim()) return null;
	const parsed = Number(value);
	if (!Number.isFinite(parsed) || parsed < 0) return undefined;
	return Math.floor(parsed);
}

function parseUsd(value: string): number | null | undefined {
	if (!value.trim()) return null;
	const parsed = Number(value);
	if (!Number.isFinite(parsed) || parsed < 0) return undefined;
	return Math.round(parsed * NANOS_PER_USD);
}

function buildLimitPayload(form: LimitsForm): KeyLimitPayload | null {
	const values = {
		dailyRequests: parseInteger(form.dailyRequests),
		weeklyRequests: parseInteger(form.weeklyRequests),
		monthlyRequests: parseInteger(form.monthlyRequests),
		dailyCostNanos: parseUsd(form.dailyCostUsd),
		weeklyCostNanos: parseUsd(form.weeklyCostUsd),
		monthlyCostNanos: parseUsd(form.monthlyCostUsd),
	};
	const invalid = Object.values(values).some((value) => value === undefined);
	if (invalid) {
		return null;
	}
	return values as KeyLimitPayload;
}

function isKeyEnabled(key: any) {
	return !["paused", "disabled", "revoked", "compromised"].includes(
		String(key?.status ?? "").toLowerCase(),
	);
}

function LimitInput({
	id,
	label,
	value,
	onChange,
	kind,
}: {
	id: string;
	label: string;
	value: string;
	onChange: (value: string) => void;
	kind: "requests" | "spend";
}) {
	const t = useTranslations("SettingsUI");
	return (
		<div className="grid min-w-0 gap-3 border-t border-border/60 py-4 sm:grid-cols-[minmax(0,20rem)_minmax(0,1fr)] sm:items-center sm:gap-8">
			<Label htmlFor={id}>{label}</Label>
			<InputGroup>
				{kind === "spend" ? (
					<InputGroupAddon><InputGroupText>$</InputGroupText></InputGroupAddon>
				) : null}
				<InputGroupInput
					id={id}
					type="number"
					min="0"
					step={kind === "spend" ? "0.01" : "1"}
					placeholder={t("strings.Unlimited")}
					value={value}
					onChange={(event) => onChange(event.target.value)}
				/>
				{kind === "requests" ? (
					<InputGroupAddon align="inline-end">
						<InputGroupText>{t("oauthDetail.requests")}</InputGroupText>
					</InputGroupAddon>
				) : null}
			</InputGroup>
		</div>
	);
}

/**
 * `connections` is set when this deployment offers Connections: the key can then
 * be allowed to use its creator's connected MCP servers. Only the creator can
 * turn that on; anyone who manages the key can turn it off.
 */
export default function KeySettingsForm({ k, connections }: { k: any; connections?: { currentUserId: string | null } | null }) {
	const t = useTranslations("SettingsUI");
	const router = useRouter();
	const invalidateSettings = useInvalidatePrivateSettings();
	const [saved, setSaved] = useState(() => ({
		enabled: isKeyEnabled(k),
		limits: initialLimits(k),
		ipAllowlist: (k.ip_allowlist ?? []) as KeyIpEntry[],
		storageLocations: (k.storage_locations ?? []) as string[],
		connectionsEnabled: k.connections_enabled === true,
	}));
	const [enabled, setEnabled] = useState(saved.enabled);
	const [limits, setLimits] = useState(saved.limits);
	const [ipAllowlist, setIpAllowlist] = useState(saved.ipAllowlist);
	const [storageLocations, setStorageLocations] = useState(saved.storageLocations);
	const [connectionsEnabled, setConnectionsEnabled] = useState(saved.connectionsEnabled);
	const [saving, setSaving] = useState(false);
	const isCreator = Boolean(connections?.currentUserId && k.created_by === connections.currentUserId);
	const revoked = ["revoked", "compromised"].includes(String(k?.status ?? "").toLowerCase());
	const dirty = useMemo(
		() =>
			enabled !== saved.enabled ||
			JSON.stringify(limits) !== JSON.stringify(saved.limits) ||
			JSON.stringify(ipAllowlist) !== JSON.stringify(saved.ipAllowlist) ||
			JSON.stringify(storageLocations) !== JSON.stringify(saved.storageLocations) ||
			connectionsEnabled !== saved.connectionsEnabled,
		[saved, enabled, limits, ipAllowlist, storageLocations, connectionsEnabled],
	);

	const updateLimit = (field: keyof LimitsForm, value: string) => {
		setLimits((current) => ({ ...current, [field]: value }));
	};

	async function onSave(event: React.FormEvent) {
		event.preventDefault();
		const limitPayload = buildLimitPayload(limits);
		if (!limitPayload) { toast.error(t("keyDetail.limitInvalid")); return; }

		setSaving(true);
		try {
			const promise = updateApiKeyAction({ data: { id: k.id, updates: { ...(enabled !== saved.enabled ? { paused: !enabled } : {}), ...(JSON.stringify(ipAllowlist) !== JSON.stringify(saved.ipAllowlist) ? { ipAllowlist } : {}), ...(JSON.stringify(storageLocations) !== JSON.stringify(saved.storageLocations) ? { storageLocations } : {}), ...(connectionsEnabled !== saved.connectionsEnabled ? { connectionsEnabled } : {}), limits: limitPayload } } });
			toast.promise(promise, {
					loading: t("strings.phraseSavingKey"),
					success: t("strings.Key updated"),
					error: (error) => error instanceof Error ? error.message : t("strings.Failed to update key"),
				},
			);
			await promise;
			setSaved({ enabled, limits, ipAllowlist, storageLocations, connectionsEnabled });
			void invalidateSettings();
			router.refresh();
		} catch {
			// The toast reports the failure; keep the unsaved form available.
		} finally {
			setSaving(false);
		}
	}

	return (
		<form id="settings" onSubmit={onSave} className="min-w-0 w-full max-w-4xl space-y-8">
			<fieldset disabled={saving} className="space-y-8">
			<section className="space-y-4">
				<div className="text-sm font-medium">{t("strings.General")}</div>
				<div className="flex items-center justify-between gap-4">
					<div>
						<div className="text-sm font-medium">{t("labels.enabled")}</div>
						<div className="text-xs text-muted-foreground">{revoked ? t("keyDetail.revokedNote") : t("strings.phraseDisabledKeysCannotMakeGatewayRequests")}</div>
					</div>
					<Switch checked={enabled} onCheckedChange={setEnabled} disabled={revoked} aria-label={t("labels.enabled")} />
				</div>
				{connections ? (
					<div className="flex items-center justify-between gap-4">
						<div>
							<div id="edit-key-connections-label" className="text-sm font-medium">{t("keyConnections.title")}</div>
							<div id="edit-key-connections-help" className="text-xs text-muted-foreground">
								{!isCreator && !connectionsEnabled ? t("keyConnections.creatorOnly") : t("keyConnections.help")}
							</div>
						</div>
						<Switch
							checked={connectionsEnabled}
							onCheckedChange={setConnectionsEnabled}
							// Turning it off is always allowed; turning it on is for the creator only.
							disabled={!connectionsEnabled && !isCreator}
							aria-labelledby="edit-key-connections-label"
							aria-describedby="edit-key-connections-help"
						/>
					</div>
				) : null}
			</section>

			<Separator />

			<section className="space-y-4">
				<div>
					<div className="text-sm font-medium">{t("strings.Limits")}</div>
					<div className="text-xs text-muted-foreground">{t("strings.phraseLeaveAFieldBlankForUnlimited")}</div>
				</div>
				<div>
					<LimitInput id="edit-key-daily-requests" label={t("keys.dailyRequests")} value={limits.dailyRequests} onChange={(value) => updateLimit("dailyRequests", value)} kind="requests" />
					<LimitInput id="edit-key-weekly-requests" label={t("keys.weeklyRequests")} value={limits.weeklyRequests} onChange={(value) => updateLimit("weeklyRequests", value)} kind="requests" />
					<LimitInput id="edit-key-monthly-requests" label={t("keys.monthlyRequests")} value={limits.monthlyRequests} onChange={(value) => updateLimit("monthlyRequests", value)} kind="requests" />
				</div>
				<div>
					<LimitInput id="edit-key-daily-spend" label={t("keys.dailySpend")} value={limits.dailyCostUsd} onChange={(value) => updateLimit("dailyCostUsd", value)} kind="spend" />
					<LimitInput id="edit-key-weekly-spend" label={t("keys.weeklySpend")} value={limits.weeklyCostUsd} onChange={(value) => updateLimit("weeklyCostUsd", value)} kind="spend" />
					<LimitInput id="edit-key-monthly-spend" label={t("keys.monthlySpend")} value={limits.monthlyCostUsd} onChange={(value) => updateLimit("monthlyCostUsd", value)} kind="spend" />
				</div>
			</section>

			<Separator />
			<KeyIpAllowlistEditor entries={ipAllowlist} onChange={setIpAllowlist} disabled={saving} />

			<Separator />
			<section className="space-y-4">
				<div>
					<label htmlFor="edit-key-storage" className="text-sm font-medium">{t("keyStorage.title")}</label>
					<p className="text-xs text-muted-foreground">{t("keyStorage.help")}</p>
				</div>
				<div className="max-w-sm"><KeyStorageLocationPicker id="edit-key-storage" value={storageLocations} onChange={setStorageLocations} disabled={saving} /></div>
			</section>

			<SettingsFormActions active={dirty || saving}>
				<Button type="button" variant="outline" disabled={saving || !dirty} onClick={() => {
					setEnabled(saved.enabled);
					setLimits(saved.limits);
					setIpAllowlist(saved.ipAllowlist);
					setStorageLocations(saved.storageLocations);
					setConnectionsEnabled(saved.connectionsEnabled);
				}}>{t("strings.Cancel")}</Button>
				<Button type="submit" disabled={saving || !dirty}>{saving ? t("strings.phraseSaving") : t("strings.Save Changes")}</Button>
			</SettingsFormActions>
			</fieldset>
		</form>
	);
}
