#!/bin/bash
# quick checks: JavaScript syntax, manifest, the Digonto Browser copy of page-agent.js is the same file
set -e
cd "$(dirname "$0")/.."
for f in extension/*.js; do node --check "$f"; done
python3 -m json.tool extension/manifest.json >/dev/null
cmp extension/page-agent.js digonto-browser/page-agent.js
python3 -m py_compile digonto-browser/digonto_ai_bridge.py
V=$(python3 -c "import json;print(json.load(open('extension/manifest.json'))['version'])")
grep -q "VERSION = \"$V\"" digonto-browser/digonto_ai_bridge.py || { echo "version differs in digonto_ai_bridge.py"; exit 1; }
echo "ok ($V)"
