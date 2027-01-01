# Store listing: Phaseo for Chrome, Edge and Brave

Used for the Chrome Web Store and Edge Add-ons submissions. Build the upload with
`node scripts/pack-browser-extension.mjs`. It leaves out the manifest `key`, which the stores refuse.

After the first publish, add each store's extension id to `extensionIds` in `src/main/browserBridge.ts`. Phaseo only
accepts connections from those ids, so until then the published extension can't connect.

## Name and summary

- **Name:** Phaseo
- **Summary (132 characters max):** Lets Phaseo's agents use your browser with your logins: in background tabs they open, and in tabs you lend them.

## Description

Phaseo is a desktop app for working with AI agents. This extension lets those agents use your own browser, signed in as
you, for tasks that need your accounts, such as:

- checking an order;
- filing an expense;
- updating a ticket.

**What agents can use**
- Tabs an agent opens. They open in the background, in a tab group for each chat, so your view doesn't change.
- Tabs you lend with the toolbar button. Click again to take a tab back.
- Agents never see or touch your other tabs.

**When you're needed**
- When a task needs a sign-in, a code sent to your phone, a passkey, a CAPTCHA, or card or bank details you didn't give it, the agent hands the tab back to you.
- When a site you asked the agent to sign in to emails you a one-time code, the agent can open your inbox in a new tab, read that one message and type the code.
- A card in the page and the toolbar wait until you click Continue. A web page can't click it for you.

**Seeing what agents do**
- The toolbar badge shows when an agent is acting (RUN) or waiting for you (WAIT).
- In a tab you can see, a strip names each action and a ring marks the element.
- The toolbar popup lists the latest actions in each tab.

**Connecting to Phaseo**
- The extension connects only to the Phaseo app on your computer (127.0.0.1), after you pair it with a one-time code
  that Phaseo shows.
- Both sides prove they know the code before either trusts the other.
- Nothing is sent to any server by this extension.

## Single purpose

Let the Phaseo desktop app's agents operate browser tabs the user explicitly gives them (tabs the agent opens and tabs
the user lends), with the user's own sessions.

## Permission justifications

| Permission | Why |
| --- | --- |
| `debugger` | Reads pages and carries out clicks, typing and navigation in the agent's tabs and lent tabs only. Agents can't use commands that close the browser, reach other tabs or targets, or read and clear every cookie. |
| `tabs` | Opens agent tabs in the background, lists the tabs agents may use, and closes them when the agent is done. |
| `tabGroups` | Keeps each chat's tabs in a tab group of its own, collapsed if you prefer. |
| `webNavigation` | Spots a popup opened by an agent tab, so it joins that chat's group and doesn't come to the front. |
| `downloads` | Tells the agent where a file its tab downloaded was saved. |
| `storage` | Keeps the pairing key on this device, and the list of agent and lent tabs while the browser runs. |
| `alarms` | Wakes the extension to reconnect to Phaseo after the browser suspends it. |

No host permissions or content scripts. The extension acts only through the `debugger` permission, on tabs it was given.

## Privacy practices

- **Data collected:** none is sent to the developer or any third party.
- **What the extension handles:** page content, such as text and form fields, in the tabs an agent uses. It's sent only
  to the Phaseo app on this computer, over a connection to 127.0.0.1 that the pairing key authenticates.
- **What's masked:**
  - Password field values are never included.
  - Parameters in addresses that look like secrets are masked before they leave the browser.
- **Remote code:** none. All code ships in the package.

## Assets to prepare

- Icon 128×128 (`icon.png`).
- Screenshots at 1280×800:
  - the toolbar popup with the action trail;
  - the handoff card;
  - agent tab groups.
- Small promo tile, 440×280 (Chrome).
