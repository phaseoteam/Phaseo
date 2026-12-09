import { Lock } from "lucide-react-native";
import { useCallback, useDeferredValue, useState } from "react";
import { View } from "react-native";
import { Logo } from "@/components/Logo";
import { Icon, OptionSheet, Segmented, Select, Switch, Text } from "@/components/ui";
import { ModelSheet, type SheetModel } from "@/features/chat/ModelSheet";
import { effortRows, sheetModelDetail } from "@/features/chat/modelSheetRows";
import { useChatModelOptions } from "@/features/chat/models";
import { agentOf, modelOf, permissionLabel, settingValue, sheetTabs, tabOf, threadSheetRows, withSetting, type ModelChoice, type ModelList, type SheetItem, type SheetTab } from "./newThread";
import type { PhoneChatMode, PhoneModel, PhonePermissionMode } from "./protocol";

/** The lab whose logo stands for a coding agent's own models when the computer doesn't name one. */
const AGENT_LABS: Record<string, string> = { codex: "openai", claude: "anthropic", grok: "xai" };

/**
 * The lab logo for a thread's model in the composer: the one the computer names, a Phaseo id's prefix, or the agent's
 * maker. Bare, at full size: a tile would shrink it to two thirds.
 */
export function modelLogo({ organisationId, model, harness, label, size = 18 }: { organisationId?: string | null; model: string; harness?: string | null; label: string; size?: number }) {
  const lab = organisationId ?? (model.includes("/") ? model.split("/")[0] : null) ?? (harness ? AGENT_LABS[harness] : undefined) ?? null;
  return <Logo id={lab} label={label} size={size} bare />;
}

/** The logo for a new thread's choice. */
export function choiceLogo(list: ModelList, choice: ModelChoice) {
  const agent = agentOf(list, choice);
  return modelLogo({ organisationId: modelOf(list, choice)?.organisationId, model: choice.model, harness: agent?.harness, label: agent?.name ?? choice.model });
}

export const MODE_LABELS: Record<PhoneChatMode, string> = { chat: "Chat", code: "Code", plan: "Plan" };

/** The thread's mode, changeable in the settings sheet. */
export type ModeControl = { value: PhoneChatMode; options: readonly PhoneChatMode[]; onChange(mode: PhoneChatMode): void };

/**
 * The chosen model's settings besides its effort, as the window's settings menu has them: a switch for on and off
 * (Fast mode, Thinking), a segmented control for a short choice (Speed, Context window), a menu for a longer one.
 */
function ModelSettingRows({ model, choice, onChoose }: { model: PhoneModel; choice: ModelChoice; onChoose(choice: ModelChoice): void }) {
  return (
    <>
      {(model.settings ?? []).map((setting) => {
        const value = settingValue(setting, choice.settings);
        const set = (next: string | boolean) => onChoose(withSetting(choice, model, setting.id, next));
        return (
          <View key={setting.id} className="min-h-8 flex-row items-center gap-3">
            <Text variant="label" numberOfLines={1} className="w-24">{setting.label}</Text>
            {setting.type === "boolean" ? (
              <View className="flex-1 items-start"><Switch value={value === true} onValueChange={set} accessibilityLabel={setting.label} /></View>
            ) : setting.options.length <= 3 ? (
              <Segmented<string> className="flex-1" value={String(value)} options={setting.options.map((option) => ({ value: option.id, label: option.label }))} onChange={set} />
            ) : (
              <Select<string> className="flex-1" size="sm" title={setting.label} value={String(value)} options={setting.options.map((option) => ({ value: option.id, label: option.label, ...(option.description ? { description: option.description } : {}) }))} onChange={set} />
            )}
          </View>
        );
      })}
    </>
  );
}

/**
 * Under the chosen model: its settings, then the mode and permissions. The settings and mode change here, the
 * permissions only on the computer.
 */
function ThreadSettingsRows({ model, choice, onChoose, mode, permission }: { model?: PhoneModel; choice: ModelChoice; onChoose(choice: ModelChoice): void; mode?: ModeControl | null; permission?: PhonePermissionMode | null }) {
  const settings = model?.settings?.length ? model : null;
  if (!settings && !mode && !permission) return null;
  return (
    <View className="gap-3 px-4 pt-3">
      {settings ? <ModelSettingRows model={settings} choice={choice} onChoose={onChoose} /> : null}
      {mode ? (
        <View className="flex-row items-center gap-3">
          <Text variant="label" className="w-24">Mode</Text>
          <Segmented<PhoneChatMode> className="flex-1" value={mode.value} options={mode.options.map((value) => ({ value, label: MODE_LABELS[value] }))} onChange={mode.onChange} />
        </View>
      ) : null}
      {permission ? (
        <View accessible accessibilityLabel={`Permissions: ${permissionLabel(permission)}. Set on the computer.`} className="min-h-8 flex-row items-center gap-3">
          <Text variant="label" className="w-24">Permissions</Text>
          <View className="min-w-0 flex-1 flex-row items-center gap-1.5">
            <Icon icon={Lock} tone="muted" size={13} />
            <Text variant="small" numberOfLines={1} className="shrink">{permissionLabel(permission)}</Text>
            <Text variant="caption" numberOfLines={1} className="shrink">· Set on the computer</Text>
          </View>
        </View>
      ) : null}
    </View>
  );
}

/** The mode alone, for a thread whose models the computer can't list. */
export function ModeSheet({ mode, open, onClose }: { mode: ModeControl; open: boolean; onClose(): void }) {
  return <OptionSheet open={open} title="Mode" value={mode.value} options={mode.options.map((value) => ({ value, label: MODE_LABELS[value] }))} onChange={mode.onChange} onClose={onClose} />;
}

/**
 * The thread's settings, opened from the model in the composer: the chosen model, its effort and other settings, the mode (Chat,
 * Code, Plan) and the permissions, which only the computer changes. Then the models: Phaseo and On this computer tabs
 * as in the window, the window's favourites first, Phaseo's models by release month (named and priced from this
 * phone's catalogue where it knows them), and each coding agent's models under its name with the older ones folded.
 */
export function DesktopModelSheet({ list, choice, onChoose, open, onClose, mode, permission }: { list: ModelList; choice: ModelChoice; onChoose(choice: ModelChoice): void; open: boolean; onClose(): void; mode?: ModeControl | null; permission?: PhonePermissionMode | null }) {
  const tabs = sheetTabs(list);
  const [tab, setTab] = useState<SheetTab>(() => tabOf(list, choice));
  const active = tabs.includes(tab) ? tab : tabs[0] ?? "local";
  const [query, setQuery] = useState("");
  const search = useDeferredValue(query);
  const [olderOpen, setOlderOpen] = useState<string[]>([]);
  const { byId } = useChatModelOptions();
  const rows = threadSheetRows({ list, tab: active, query: search, olderOpen });
  const describe = useCallback(({ key, agent, model }: SheetItem): SheetModel => {
    if (agent.source === "phaseo") {
      const option = byId.get(model.id);
      return { id: key, label: option?.label ?? model.name, detail: option ? sheetModelDetail(option) : model.id, orgId: option?.orgId ?? model.organisationId ?? model.id.split("/")[0] ?? null, orgName: option?.orgName ?? null };
    }
    return { id: key, label: model.name, detail: model.name === model.id ? agent.name : `${agent.name} · ${model.id}`, orgId: model.organisationId ?? AGENT_LABS[agent.harness] ?? null, orgName: agent.name };
  }, [byId]);
  const agent = agentOf(list, choice);
  const model = modelOf(list, choice);
  const selectedKey = `${choice.harness}:${choice.accountId ?? ""}:${choice.model}`;
  const pick = useCallback((item: SheetItem) => {
    // Another model starts on its own default effort.
    if (`${item.agent.harness}:${item.agent.accountId ?? ""}:${item.model.id}` !== selectedKey) onChoose({ harness: item.agent.harness, ...(item.agent.accountId ? { accountId: item.agent.accountId } : {}), model: item.model.id, effort: null });
  }, [onChoose, selectedKey]);
  const toggleOlder = useCallback((key: string) => {
    const harness = key.startsWith("older:") ? key.slice("older:".length) : null;
    if (harness) setOlderOpen((current) => (current.includes(harness) ? current.filter((value) => value !== harness) : [...current, harness]));
  }, []);
  return (
    <ModelSheet<SheetItem>
      open={open}
      onClose={onClose}
      title={mode || permission || model?.settings?.length ? "Thread settings" : "Model"}
      settings={<ThreadSettingsRows model={model} choice={choice} onChoose={onChoose} mode={mode} permission={permission} />}
      query={query}
      onQuery={setQuery}
      controls={tabs.length > 1 ? (
        <View className="px-4">
          <Segmented<SheetTab> value={active} options={tabs.map((value) => ({ value, label: value === "phaseo" ? "Phaseo" : "On this computer" }))} onChange={setTab} />
        </View>
      ) : null}
      rows={rows}
      describe={describe}
      selected={agent && model ? describe({ key: selectedKey, agent, model }) : { id: selectedKey, label: choice.model }}
      selectedId={selectedKey}
      onPick={pick}
      onShowMore={toggleOlder}
      effort={model?.efforts?.length ? { model: model.name, rows: effortRows(model.efforts, model.defaultEffort, choice.effort), onPick: (effort) => onChoose({ ...choice, effort }) } : null}
    />
  );
}
