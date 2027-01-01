import { useId, useState } from "react";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { useTranslations } from "@/i18n/react";
import { useCanSimulateProvider } from "./ChatAuthProvider";
import { defaultSimulation, saveSimulation, simulationSettings, type Simulation } from "@/lib/chat/providerLock";

const outcomes = ["success", "error", "limit", "outage"] as const;

export function SimulationSettings({ model, text = false }: { model: string; text?: boolean }) {
	const responseId = useId();
	const allowed = useCanSimulateProvider();
	const t = useTranslations("SettingsUI.providerDashboard.hub.requestTest");
	const [reset, setReset] = useState(0);
	const [settings, setSettings] = useState(() => simulationSettings(model));
	if (!allowed) return null;
	const options = outcomes.map(value => ({ value, label: t(value === "success" ? "normal" : value) }));
	function update(change: Partial<Simulation>) {
		const next = { ...settings, ...change };
		saveSimulation(model, next);
		setSettings(next);
	}
	function numeric(field: "latencyMs" | "tokensPerSecond", min: number, max: number) {
		return <label className={text ? "grid min-w-0 gap-1 text-xs" : "col-span-full grid min-w-0 gap-1 text-xs"}>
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
		<div className="grid grid-cols-2 items-end gap-2 sm:flex sm:flex-wrap sm:[&>label]:min-w-28 sm:[&>label]:flex-1">
			<div className="col-span-full grid min-w-0 flex-1 gap-1 sm:min-w-44">
				<label className="text-xs" htmlFor={responseId}>{t("response")}</label>
				<Select items={options} value={settings.outcome} onValueChange={outcome => update({ outcome })}>
					<SelectTrigger id={responseId} className="w-full max-sm:min-h-10">
						<SelectValue />
					</SelectTrigger>
					<SelectContent className="sm:min-w-48">
						{options.map(({ value, label }) => <SelectItem key={value} value={value}>{label}</SelectItem>)}
					</SelectContent>
				</Select>
			</div>
			{numeric("latencyMs", 0, 10000)}
			{text && numeric("tokensPerSecond", 2, 250)}
		</div>
		<p className="text-xs text-muted-foreground">{t("controlHint")}</p>
	</fieldset>;
}
