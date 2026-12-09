import { usePersistedState } from "../lib/persistedState";
import { isMac } from "../lib/shortcuts";
import { setSendKey, useSendKey } from "../chat/sendKey";
import { shortcut } from "../lib/keybindings";
import { Select } from "../components/Select";
import { Switch } from "../components/ui/switch";
import { historyPageSizes, quitConfirmations, type ChatPreferences } from "../../shared/chatPreferences";
import { cn } from "../lib/utils";
import { usePreferences } from "./GeneralSettings";
import { SettingsButton, SettingsNote, SettingsPageLayout, SettingsRow, SettingsSection, settingsInput } from "./SettingsLayout";
import { useEffect, useState } from "react";
import { Volume2 } from "lucide-react";
import { canReadAloud, defaultReadAloudSettings, previewVoice, readAloudRates, readAloudSettingsKey, type ReadAloudSettings } from "../lib/readAloud";

/** Search words for Settings → Chat. */
export const chatSettingsKeywords = "chat message box composer send enter shortcut new line follow-up follow up queue steer running turn rich text markdown format hold quit ctrl+q cmd+qting bold italic plain text quit quitting confirm close window exit ask before quitting working chats history messages per page page size scroll back load earlier long chats read aloud speak speech voice voices text to speech tts speed listen";

/** Saves one change to the chat group, keeping the rest. */
function useChatPreferences() {
	const { preferences, save, ready, busy, error } = usePreferences();
	const chat = preferences.chat;
	const change = (value: Partial<ChatPreferences>) => void save({ ...preferences, chat: { ...chat, ...value } });
	return { chat, change, disabled: !ready || busy, error, preferences, save };
}

export function ChatSettings() {
	const { chat, change, disabled, error } = useChatPreferences();
	const sendKey = useSendKey(), mod = isMac() ? "⌘" : "Ctrl";
	const sendAndNew = shortcut("composer.sendAndNewChat"), sendAndNext = shortcut("composer.sendAndNextChat"), steer = shortcut("composer.steer");
	const other = sendKey === "enter" ? `${mod}+Enter` : "Enter";
	return <SettingsPageLayout title="Chat">
		<SettingsSection title="Message box" label="Message box">
			<SettingsRow title="Send with" description={`${sendKey === "enter" ? "Shift+Enter adds a new line." : "Enter adds a new line."}${sendAndNew ? ` ${sendAndNew} sends and starts a new chat.` : ""}${sendAndNext ? ` ${sendAndNext} sends and goes to the next chat in the sidebar.` : ""}`}
				control={<Select label="Send with" value={sendKey} onValueChange={value => setSendKey(value === "mod+enter" ? "mod+enter" : "enter")}
					options={[{ value: "enter", label: "Enter" }, { value: "mod+enter", label: `${mod}+Enter` }]} />} />
			<SettingsRow title="Follow-ups while an agent works" description={chat.followUp === "steer"
				? `Sending puts your message into the running turn, so the agent sees it straight away.${sendKey === "enter" ? ` ${other} queues it for after the turn instead.` : ""}`
				: `Sending queues your message for after the turn.${sendKey === "enter" ? ` ${other} puts it into the running turn instead.` : steer ? ` ${steer} puts it into the running turn instead.` : ""}`}
				control={<Select label="Follow-ups while an agent works" disabled={disabled} value={chat.followUp} onValueChange={value => change({ followUp: value === "steer" ? "steer" : "queue" })}
					options={[{ value: "queue", label: "Queue (default)" }, { value: "steer", label: "Steer" }]} />} />
			<SettingsRow title="Rich text" description="Show Markdown formatting, such as bold, headings and code, as you type: in message boxes, comments, issues, instructions and other places you write Markdown. Off keeps the text plain; the characters you type are the same either way."
				control={<Switch aria-label="Rich text in the message box" disabled={disabled} checked={chat.richTextComposer} onCheckedChange={richTextComposer => change({ richTextComposer })} />} />
		</SettingsSection>
		<SettingsSection title="History" label="History">
			<SettingsRow title="Messages per page" description={`How many messages a chat opens with, and how many more load as you scroll back. Fewer opens long chats and loads each page sooner; more loads less often. From ${historyPageSizes.minimum} to ${historyPageSizes.maximum}; ${historyPageSizes.default} by default.`}
				control={<input type="number" min={historyPageSizes.minimum} max={historyPageSizes.maximum} step={1} aria-label="Messages per page" key={chat.historyPageSize} defaultValue={chat.historyPageSize} disabled={disabled}
					onBlur={event => { const value = Math.round(Number(event.target.value)); if (Number.isFinite(value) && value >= historyPageSizes.minimum && value <= historyPageSizes.maximum && value !== chat.historyPageSize) change({ historyPageSize: value }); else event.target.value = String(chat.historyPageSize); }}
					onKeyDown={event => { if (event.key === "Enter") event.currentTarget.blur(); }}
					className={cn(settingsInput, "w-20 text-right")} />} />
		</SettingsSection>
		<ReadAloudSection />
		<SettingsSection title="Quitting" label="Quitting">
			<SettingsRow title="Protect against quitting" description={`Quitting stops chats that are still working; they continue the next time Phaseo opens (Settings → Maintenance). Holding means ${isMac() ? "⌘Q" : "Ctrl+Q"} quits only once held for a second, and other ways of quitting${isMac() ? "" : ", such as closing the last window,"} ask while chats are working.`}
				control={<Select label="Protect against quitting" disabled={disabled} value={chat.quitConfirmation} onValueChange={value => { const choice = quitConfirmations.find(option => option === value); if (choice) change({ quitConfirmation: choice }); }}
					options={[{ value: "hold", label: `Hold ${isMac() ? "⌘Q" : "Ctrl+Q"} to quit (default)` }, { value: "working", label: "Ask while chats are working" }, { value: "always", label: "Always ask" }, { value: "direct", label: "Quit straight away" }]} />} />
		</SettingsSection>
		{error && <SettingsNote tone="error" role="alert">{error}</SettingsNote>}
	</SettingsPageLayout>;
}

/** The voices installed on this computer; the list fills in once the system has loaded them. */
function useVoices() {
	const [voices, setVoices] = useState<SpeechSynthesisVoice[]>(() => canReadAloud() ? window.speechSynthesis.getVoices() : []);
	useEffect(() => {
		if (!canReadAloud()) return;
		const load = () => setVoices(window.speechSynthesis.getVoices());
		load();
		window.speechSynthesis.addEventListener("voiceschanged", load);
		return () => window.speechSynthesis.removeEventListener("voiceschanged", load);
	}, []);
	return voices;
}

/** Read aloud (a reply's actions): the system voice and the speed it starts at. Kept on this computer. */
function ReadAloudSection() {
	const [settings, setSettings] = usePersistedState<ReadAloudSettings>(readAloudSettingsKey, defaultReadAloudSettings);
	const voices = useVoices();
	if (!canReadAloud()) return null;
	const chosen = voices.some(voice => voice.voiceURI === settings.voice) ? settings.voice! : "";
	const rate = readAloudRates.find(value => value === settings.rate) ?? 1;
	return <SettingsSection title="Read aloud" label="Read aloud">
		<SettingsRow title="Voice" description="The voice that reads replies aloud, from the voices installed on this computer. Nothing is sent over the network. Add voices in your system's speech settings."
			control={<div className="flex items-center gap-2">
				<Select label="Voice" disabled={!voices.length} value={chosen} onValueChange={value => setSettings({ ...settings, voice: value || undefined })}
					options={[{ value: "", label: "System default" }, ...voices.map(voice => ({ value: voice.voiceURI, label: voice.name }))]} />
				<SettingsButton title="Hear this voice" onClick={() => previewVoice(chosen || undefined, rate)}><Volume2 />Preview</SettingsButton>
			</div>} />
		<SettingsRow title="Speed" description="How fast replies are read at first. The player above the message box changes it while a reply is read."
			control={<Select label="Read aloud speed" value={String(rate)} onValueChange={value => setSettings({ ...settings, rate: Number(value) })}
				options={readAloudRates.map(value => ({ value: String(value), label: value === 1 ? "1× (default)" : `${value}×` }))} />} />
	</SettingsSection>;
}

/** Search words for Settings → Diffs. */
export const diffSettingsKeywords = "diffs diff layout unified split side by side whitespace ignore hide colours colors colour blind color blind red green blue orange accessibility files expanded collapsed default file state open panes automatically pull requests open in phaseo github";

export function DiffSettings() {
	const { chat, change, disabled, error, preferences, save } = useChatPreferences();
	const [autoOpenPanes, setAutoOpenPanes] = usePersistedState("phaseo.desktop.panes.autoOpen", true);
	return <SettingsPageLayout title="Diffs">
		<SettingsSection title="Showing changes" label="Showing changes">
			<SettingsRow title="Layout" description="How diffs open in the changes panel and a pull request's Code tab. The layout buttons there change this too."
				control={<Select label="Diff layout" disabled={disabled} value={chat.diffLayout} onValueChange={value => change({ diffLayout: value === "split" ? "split" : "unified" })}
					options={[{ value: "unified", label: "Unified (default)" }, { value: "split", label: "Split" }]} />} />
			<SettingsRow title="Hide whitespace changes" description="Leave out lines that only change spaces, tabs or line endings. The whitespace button in each diff changes this too."
				control={<Switch aria-label="Hide whitespace changes" disabled={disabled} checked={chat.diffIgnoreWhitespace} onCheckedChange={diffIgnoreWhitespace => change({ diffIgnoreWhitespace })} />} />
			<SettingsRow title="Colours" description="Added and removed lines in red and green, or in blue and orange, which are easier to tell apart if you confuse red and green."
				control={<Select label="Diff colours" disabled={disabled} value={chat.diffColours} onValueChange={value => change({ diffColours: value === "blue-orange" ? "blue-orange" : "red-green" })}
					options={[{ value: "red-green", label: "Red and green (default)" }, { value: "blue-orange", label: "Blue and orange" }]} />} />
			<SettingsRow title="Default file state" description="Start with files expanded or collapsed when opening diffs or a pull request's Code tab."
				control={<Select label="Default diff file state" disabled={disabled} value={preferences.diffFilesCollapsed ? "collapsed" : "expanded"} onValueChange={value => void save({ ...preferences, diffFilesCollapsed: value === "collapsed" })}
					options={[{ value: "expanded", label: "Expanded" }, { value: "collapsed", label: "Collapsed" }]} />} />
		</SettingsSection>
		<SettingsSection title="Panes" label="Panes">
			<SettingsRow title="Open panes automatically" description="Show the diff when a turn changes files, and a pull request when one is linked to the chat. Using the pane during a turn holds this back."
				control={<Switch aria-label="Open panes automatically" checked={autoOpenPanes} onCheckedChange={setAutoOpenPanes} />} />
			<SettingsRow title="Open pull requests in Phaseo" description={`Clicking a pull request link opens it in Phaseo. ${isMac() ? "⌘-click" : "Ctrl-click"} or middle-click still opens it on GitHub. Turn off to open pull request links like any other link, on GitHub.`}
				control={<Switch aria-label="Open pull requests in Phaseo" disabled={disabled} checked={preferences.openPullRequestsInApp} onCheckedChange={value => void save({ ...preferences, openPullRequestsInApp: value })} />} />
		</SettingsSection>
		{error && <SettingsNote tone="error" role="alert">{error}</SettingsNote>}
	</SettingsPageLayout>;
}
