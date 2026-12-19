# Digonto AI – browser extension

Lets **your own Digonto AI** (running on your home server) use **your browser** – like Claude in Chrome, but private:
open pages, read them, click, fill forms and take screenshots, with your own sign-ins. Only when you switch it on.

**Safety, built in on both sides (extension and server):**
- never types into password, card, PIN or code fields – you do that;
- never clicks pay / buy / checkout buttons – the AI never pays or buys;
- clicks that send, post, delete or confirm show you an **Allow / Don't allow** card in Digonto AI first;
- works in its own pink **“Digonto AI”** tab group; a glowing frame shows where it is working;
- the switch in the extension turns it off at once; the activity list shows everything it did.

## Install (Chrome, Edge, Brave, Chromium)
1. Download `digonto-ai-extension.zip` from the latest [release](../../releases/latest) and unzip it.
2. Open `chrome://extensions` (`edge://extensions`), switch on **Developer mode**, press **Load unpacked**, choose the folder.
3. In Digonto AI: your menu → **Connections** → **Browser** → **Add a browser**. Copy the server address and the
   pairing key into the extension (click its icon).

The browser must trust your Digonto certificate (open the server's start page once and install it), because the
extension talks to `https://<server>:3000`.

## Digonto Browser
Digonto Browser has the same thing built in: `digonto-browser/digonto_ai_bridge.py` + `page-agent.js`
(menu **Digonto AI** → Connect). It runs the agent in its own JavaScript world, so pages can't see or change it.

## How it works
The extension long-polls `GET /api/bridge/poll` on your server with its device key and runs each command
(`tabs, open, read, describe, click, type, select, key, scroll, back, shot, close`) in the browser, then posts the
answer to `/api/bridge/result`. It talks to nothing else.

Part of the [Digonto](https://digonto.dev) programs – free and open source (AGPL-3.0-or-later).
