# CONTEXT – Digonto AI extension

> Read this first. Status and open work are in [PROJECT_NOTES.md](PROJECT_NOTES.md).

## What it is
The browser side of **Digonto AI** (the Claude-like AI on the home server, `/opt/digonto-ai`, built by
`digonto-server-setup.sh`). Chrome MV3 extension + the same feature for Digonto Browser.

## Structure
- `extension/` – manifest.json, background.js (long poll + commands), page-agent.js (runs in the page), popup.*, icons/.
- `digonto-browser/` – digonto_ai_bridge.py (Qt WebEngine version, `install(main_window)`) + a copy of page-agent.js.
- `tools/check.sh` – syntax checks; page-agent.js must be the same in both places; versions must match.

## Protocol (server: agent.py "the user's browser" + server.py bridge_poll / bridge_result)
- Pairing: Digonto AI → Connections → Browser → key `dgb_…` (stored hashed in table `devices`).
- `GET /api/bridge/poll?wait=20&name=&version=&on=1` (Authorization: Bearer key) → `{"cmd": {"id","op","args"} | null}`.
- `POST /api/bridge/result {"id","ok","data"}`.
- Agent tools: browser_tabs/open/read/click/type/select/scroll/key/back/screenshot/close_tab (group "browser",
  offered only while a browser polled in the last 45 s).

## Rules (keep them)
- Never type into password / card / code fields; never click pay / buy (page-agent.js AND agent.py check).
- Risky clicks (send, post, delete, confirm …) always go through the server's approval card.
- Talks only to the paired server. No analytics, no other hosts.
- page-agent.js changes: copy to digonto-browser/, raise the version in manifest.json and digonto_ai_bridge.py.
