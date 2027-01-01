/* global chrome, document */
// The toolbar popup: pairing, lending the current tab (or taking it back), and Continue while an agent waits for you.
const $ = id => document.getElementById(id);
const ask = message => chrome.runtime.sendMessage(message);
let tabId;

function showError(text) { $("error").hidden = !text; $("error").textContent = text ?? ""; }
async function render() {
	const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
	tabId = tab?.id;
	const status = await ask({ type: "status", tabId });
	$("status").innerHTML = "";
	const strong = document.createElement("strong");
	strong.textContent = !status.paired ? "Not paired" : status.connected ? "Connected" : "Phaseo isn't running";
	$("status").append(strong, document.createTextNode(status.paired ? ` as ${status.name.charAt(0).toUpperCase()}${status.name.slice(1)}` : " with Phaseo yet"));
	$("pair").hidden = status.paired;
	$("footer").hidden = !status.paired;
	$("reconnect").hidden = status.connected;
	const state = status.tab ?? {};
	$("handoff").hidden = !state.handoff;
	$("reason").textContent = state.handoff ?? "";
	$("tab").hidden = !status.paired || !tab || !/^https?:/.test(tab.url ?? "");
	$("lend").hidden = state.lent || state.agent;
	$("takeBack").hidden = !(state.lent || state.agent);
	const trail = Array.isArray(state.trail) ? state.trail : [];
	$("trailSection").hidden = !trail.length;
	$("trail").replaceChildren(...trail.map(entry => {
		const item = document.createElement("li"), time = document.createElement("time"), label = document.createElement("span");
		time.textContent = new Date(entry.at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" });
		label.textContent = entry.label.charAt(0).toUpperCase() + entry.label.slice(1);
		item.append(time, label);
		return item;
	}));
	$("tabHint").textContent = state.agent ? "An agent opened this tab. Take it back to stop agents using it." : state.lent ? "Agents can use this tab. Take it back any time." : "Agents only use tabs they open and tabs you lend.";
}
async function run(message) {
	showError();
	const result = await ask(message);
	if (result && result.ok === false && result.error) showError(result.error);
	await render();
}
$("pairForm").addEventListener("submit", event => { event.preventDefault(); void run({ type: "pair", code: $("code").value }); });
$("lend").addEventListener("click", () => void run({ type: "lend", tabId }));
$("takeBack").addEventListener("click", () => void run({ type: "takeBack", tabId }));
$("continue").addEventListener("click", () => void run({ type: "handoff", tabId, outcome: "continued" }));
$("stop").addEventListener("click", () => void run({ type: "handoff", tabId, outcome: "cancelled" }));
$("reconnect").addEventListener("click", () => void run({ type: "reconnect" }));
$("unpair").addEventListener("click", () => void run({ type: "unpair" }));
void render();
