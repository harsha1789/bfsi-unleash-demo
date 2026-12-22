#!/bin/bash
# Fills the current public URL into the AgentMesh prompt and copies it to the clipboard.
HERE="$(cd "$(dirname "$0")" && pwd)"
URL=$(cat "$HERE/public-url.txt" 2>/dev/null)
[ -z "$URL" ] && { echo "No public URL yet. Run ~/bfsi-unleash-demo/jury/start.sh first."; exit 1; }
awk '/^-{20,}/{c++; next} c==1' "$HERE/../agentmesh/CLAUDE_CHROME_PROMPT.md" | sed "s#<PUBLIC_URL>#$URL#g" | pbcopy
echo "Copied the AgentMesh prompt with $URL to the clipboard."
echo "Now: Chrome → AgentMesh tab → Claude in Chrome → ⌘V"
