# Store listing: Phaseo for Chrome, Edge and Brave

Used for the Chrome Web Store and Edge Add-ons submissions. Build the upload with
`node scripts/pack-browser-extension.mjs`. It leaves out the manifest `key`, which the stores refuse. Brave installs
from the Chrome Web Store.

## Extension ids

Phaseo only accepts connections from the ids in `extensionIds` in `src/main/browserBridge.ts`.

| Where from | Id |
| --- | --- |
| Loaded unpacked from the app (manifest `key`) | `hakpcacofdnnhhfjnlggfagnfijleend` |
| Edge Add-ons | `ojegiifhmpflgdoedgoggbkdimlpnmkp` |
| Chrome Web Store | Not created yet. The id appears when the item is first uploaded as a draft; add it then. |

## Release order

1. The privacy policy at https://phaseo.app/privacy covers the extension (section 2.8).
2. A desktop release includes every store id above. Otherwise a store-installed extension can't connect, and
   reviewers can't test it.
3. Upload the package and submit. Reviewers need a public download link for Phaseo Desktop (see "Notes for reviewers").
4. Once a listing is live, point Settings → Your browser at it instead of the "Load unpacked" steps.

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
- A green dot on a tab's icon marks a tab an agent is using. It turns amber when the agent is waiting for you.
- The toolbar badge shows when an agent is acting (RUN) or waiting for you (WAIT).
- In a tab you can see, a strip names each action and a ring marks the element.
- The toolbar popup lists the latest actions in each tab.

**Connecting to Phaseo**
- The extension connects only to the Phaseo app on your computer (127.0.0.1), after you pair it with a one-time code
  that Phaseo shows.
- Both sides prove they know the code before either trusts the other.
- The extension itself sends nothing to any server. What agents read goes to the Phaseo app, which includes it in that
  chat with the AI model you chose.

Requires the Phaseo desktop app for Windows or macOS.

## Single purpose

Let the Phaseo desktop app's agents operate browser tabs the user explicitly gives them (tabs the agent opens and tabs
the user lends), with the user's own sessions.

## Permission justifications

| Permission | Why |
| --- | --- |
| `debugger` | Reads pages and carries out clicks, typing and navigation in the agent's tabs and lent tabs only. It also marks those tabs: it shows the handoff card and draws the dot on the tab's icon. Agents can't use commands that close the browser, reach other tabs or targets, or read and clear every cookie. |
| `tabs` | Opens agent tabs in the background, lists the tabs agents may use, and closes them when the agent is done. |
| `tabGroups` | Keeps each chat's tabs in a tab group of its own, collapsed if you prefer. |
| `webNavigation` | Spots a popup opened by an agent tab, so it joins that chat's group and doesn't come to the front, and redraws the tab dot when an agent tab loads a new page. |
| `downloads` | Tells the agent where a file its tab downloaded was saved. |
| `storage` | Keeps the pairing key on this device, and the list of agent and lent tabs while the browser runs. |
| `alarms` | Wakes the extension to reconnect to Phaseo after the browser suspends it. |

No host permissions or content scripts. The extension acts only through the `debugger` permission, on tabs it was given.

## Privacy practices

- **Privacy policy:** https://phaseo.app/privacy (section 2.8 covers the extension).
- **Where data goes:**
  - The extension reads page content (text, links, form fields and addresses) only in the tabs an agent uses.
  - It sends that only to the Phaseo app on this computer, over a connection to 127.0.0.1 that the pairing key
    authenticates.
  - Phaseo then includes it in that chat with the AI model the person chose, through Phaseo Gateway or a provider they
    connected.
  - The extension has no analytics and sends nothing to Phaseo's servers itself.
- **What's left out:**
  - Phaseo's page snapshots leave out the values of password fields.
  - Phaseo masks parameters in addresses that look like secrets.
- **Remote code:** none. All code ships in the package.

### Chrome Web Store "Data usage" answers

A page snapshot carries the visible text and the non-password form values of whatever page the tab shows, and it reaches
the chosen model unfiltered. So declare everything a page someone lends or asks an agent to open could show. Handing
payment entry back to the person doesn't change this, because the agent can still read pages such as statements or
expense reports.

- **Personally identifiable information:** yes. Pages show names, addresses, email addresses and account details.
- **Health information:** yes, if the person lends or opens a health-related page.
- **Financial and payment information:** yes. Bank, expense and order pages show balances, transactions and invoices.
- **Authentication information:** yes. The agent can type a password or code the person gave it for the task.
- **Personal communications:** yes. The agent can read email and messages on pages it's given, including one emailed
  sign-in code in the person's inbox.
- **Web history:** yes. The addresses and titles of the agent's tabs and lent tabs only.
- **Website content:** yes. Page text, links, element labels and form fields.
- **Location:** no. The extension never asks for the device's location. An address shown on a page counts under
  personally identifiable information.
- **User activity:** no. The extension doesn't watch the person's own clicks, keystrokes or browsing. It acts only on
  the agent's tabs and lent tabs.

Certify all three: not sold to third parties, not used for purposes unrelated to the single purpose, and not used for
creditworthiness or lending.

## Store details

| Field | Edge Add-ons | Chrome Web Store |
| --- | --- | --- |
| Category | Productivity | Productivity → Workflow & Planning |
| Language | English | English |
| Website | https://phaseo.app | https://phaseo.app |
| Support | support@phaseo.app | support@phaseo.app |
| Visibility | Public, all markets | Public, all regions |
| Mature content | No | No |
| Search terms (Edge only) | AI agent, browser automation, Phaseo, assistant, tabs | n/a |

The Chrome Web Store developer account needs a one-time registration fee, 2-Step Verification, a verified contact
email and the trader declaration before the first item can be submitted.

## Assets

| Asset | Size | Edge | Chrome |
| --- | --- | --- | --- |
| Store icon | `icon.png` 512×512 (Edge); 128×128 with about 16 px transparent padding (Chrome) | Required | Required |
| Screenshots | 1280×800, up to 6 (Edge) or 5 (Chrome) | Optional | At least 1 |
| Small promo tile | 440×280 | Optional | Required |
| Marquee promo tile | 1400×560 | n/a | Optional |

Screenshots should show real Phaseo pages:
- the toolbar popup with the action trail;
- the action strip and ring;
- the handoff card;
- lending a tab;
- pairing.

Crop out the browser's tab strip and the "started debugging this browser" bar.

## Notes for reviewers

This extension is the companion to the Phaseo desktop app (Windows and macOS). On its own it does nothing visible except
the toolbar popup, which shows "Not paired".

To test:
1. Install Phaseo Desktop: <public download link>
2. In Phaseo, open Settings → Your browser and click Pair a browser. It shows a one-time code.
3. Click the Phaseo toolbar button and enter the code.
4. Start a chat in Phaseo and ask it to, for example, "open bing.com in my browser and search for the weather". A tab
   group opens in the background, the tab's icon gets a green dot and the badge shows RUN.

Permissions: `debugger` is how the extension reads pages and clicks and types in the agent's own tabs and in tabs the
user lends with the toolbar button; it never attaches to other tabs. The extension has no host permissions or content
scripts, loads no remote code, and talks only to 127.0.0.1 on ports 47819–47823.
