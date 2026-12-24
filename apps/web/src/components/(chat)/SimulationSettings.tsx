import { useState } from "react";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { useTranslations } from "@/i18n/react";
import { useCanSimulateProvider } from "./ChatAuthProvider";
import { defaultSimulation, saveSimulation, simulationSettings, type Simulation } from "@/lib/chat/providerLock";

export function SimulationSettings({ model, text = false }: { model: string; text?: boolean }) {
	const allowed = useCanSimulateProvider();
	const t = useTranslations("SettingsUI.providerDashboard.hub.requestTest");
	const [reset, setReset] = useState(0);
	const [settings, setSettings] = useState(() => simulationSettings(model));
	if (!allowed) return null;
	function update(change: Partial<Simulation>) {
		const next = { ...settings, ...change };
		saveSimulation(model, next);
		setSettings(next);
	}
	function numeric(field: "latencyMs" | "tokensPerSecond", min: number, max: number) {
		return <label className="grid gap-1 text-xs">
			{t(field)}
			<Input type="number" min={min} max={max} key={field + reset} defaultValue={settings[field]}
				onChange={event => {
					if (event.currentTarget.validity.valid && Number.isInteger(event.currentTarget.valueAsNumber)) {
						update({ [field]: event.currentTarget.valueAsNumber });
					}
				}}
				onBlur={event => {
					const input = event.currentTarget;
					const value = Number.isFinite(input.valueAsNumber)
						? Math.max(min, Math.min(max, Math.round(input.valueAsNumber))) : settings[field];
					input.value = String(value);
					update({ [field]: value });
				}} />
		</label>;
	}
	return <fieldset className="col-span-full grid min-w-0 gap-3 rounded-lg border bg-muted/30 p-3">
		<div className="flex items-center justify-between gap-2">
			<span className="text-xs font-medium">Fake Provider</span>
			<Button type="button" variant="ghost" size="sm" onClick={() => { update(defaultSimulation); setReset(n => n + 1); }}>{t("resetControls")}</Button>
		</div>
		<div className="flex flex-wrap items-end gap-2 [&>label]:min-w-28 [&>label]:flex-1">
			<label className="grid gap-1 text-xs">{t("response")}
				<select className="h-9 min-w-0 rounded-md border bg-background px-2 text-sm"
					value={settings.outcome} onChange={e => update({ outcome: e.target.value })}>
					{(["success", "error", "limit", "outage"] as const).map(key =>
						<option key={key} value={key}>{t(key === "success" ? "normal" : key)}</option>)}
				</select>
			</label>
			{numeric("latencyMs", 0, 10000)}
			{text && numeric("tokensPerSecond", 2, 250)}
		</div>
		<p className="text-xs text-muted-foreground">{t("controlHint")}</p>
	</fieldset>;
}
