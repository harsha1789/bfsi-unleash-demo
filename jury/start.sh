#!/bin/bash
# ConfigZERO jury setup: dashboard (localhost only) + demo API + Cloudflare tunnel, in one go.
# Run in its own Terminal window and leave it open. Ctrl+C stops the demo and the tunnel.
set -u
HERE="$(cd "$(dirname "$0")" && pwd)"; DEMO="$(dirname "$HERE")"; DASH="$HOME/unleash-hackathon"
LOGS="$HERE/logs"; mkdir -p "$LOGS"
ok()   { printf '  \033[32m✔\033[0m %s\n' "$*"; }
fail() { printf '  \033[31m✘ %s\033[0m\n' "$*"; exit 1; }
step() { printf '\n\033[1m%s\033[0m\n' "$*"; }

# Keep the Mac awake while this script runs (display, idle and system sleep)
caffeinate -dimsu -w $$ &

step "1. Database"
pg_isready -q -h localhost -p 5432 || brew services start postgresql@16 >/dev/null 2>&1 || true
for i in $(seq 1 15); do pg_isready -q -h localhost -p 5432 && break; sleep 1; done
pg_isready -q -h localhost -p 5432 && ok "PostgreSQL is up" || fail "PostgreSQL is not running"

step "2. ConfigZERO dashboard (localhost:4243, stays private)"
if curl -sf -o /dev/null http://localhost:4243/health; then ok "already running"
else
  ( cd "$DASH" && PATH=/opt/homebrew/opt/node@26/bin:$PATH \
    DATABASE_URL=postgres://unleash_user:password@localhost:5432/unleash_hackathon DATABASE_SSL=false \
    HTTP_PORT=4243 UNLEASH_UI_NAME="ConfigZERO" TZ=UTC nohup node dist/server.js >"$LOGS/dashboard.log" 2>&1 & )
  for i in $(seq 1 60); do curl -sf -o /dev/null http://localhost:4243/health && break; sleep 1; done
  curl -sf -o /dev/null http://localhost:4243/health && ok "started (log: jury/logs/dashboard.log)" || fail "dashboard did not start, see jury/logs/dashboard.log"
fi

step "3. API key (same key every run, so the AgentMesh connector never needs changing)"
if [ ! -f "$HERE/.env" ]; then echo "DEMO_API_KEY=$(openssl rand -hex 24)" >"$HERE/.env"; chmod 600 "$HERE/.env"; fi
source "$HERE/.env"; ok "key in jury/.env"

step "4. Cloudflare tunnel for the demo API only (port 4330)"
pkill -f "cloudflared tunnel.*localhost:4330" 2>/dev/null; sleep 1
cloudflared tunnel --no-autoupdate --url http://localhost:4330 >"$LOGS/tunnel.log" 2>&1 &
TUNNEL_PID=$!
PUBLIC_URL=""
for i in $(seq 1 40); do
  PUBLIC_URL=$(grep -oE 'https://[a-z0-9-]+\.trycloudflare\.com' "$LOGS/tunnel.log" | head -1)
  [ -n "$PUBLIC_URL" ] && break; sleep 1
done
[ -n "$PUBLIC_URL" ] && ok "$PUBLIC_URL" || fail "no tunnel URL (blocked network? see jury/logs/tunnel.log, try a phone hotspot)"
echo "$PUBLIC_URL" >"$HERE/public-url.txt"

step "5. Demo API (port 4330, restarts itself if it ever crashes)"
for pid in $(lsof -ti tcp:4330 -sTCP:LISTEN); do kill "$pid"; done; sleep 1
(
  cd "$DEMO"
  while true; do
    DEMO_API_KEY="$DEMO_API_KEY" PUBLIC_URL="$PUBLIC_URL" UNLEASH_URL=http://localhost:4243 \
      node server.mjs >>"$LOGS/demo.log" 2>&1
    echo "$(date) demo exited, restarting" >>"$LOGS/demo.log"; sleep 1
  done
) &
DEMO_LOOP=$!
cleanup() { echo; echo "Stopping demo and tunnel (dashboard keeps running)"; kill $DEMO_LOOP $TUNNEL_PID 2>/dev/null; for p in $(lsof -ti tcp:4330 -sTCP:LISTEN); do kill "$p"; done; exit 0; }
trap cleanup INT TERM
for i in $(seq 1 20); do curl -sf -o /dev/null http://localhost:4330/healthz && break; sleep 1; done
ok "running locally"

step "6. Waiting for the public address to answer"
for i in $(seq 1 60); do curl -sf -o /dev/null "$PUBLIC_URL/healthz" && break; sleep 2; done
curl -sf -o /dev/null "$PUBLIC_URL/healthz" && ok "public address answers" || echo "  ! not answering yet; run jury/check.sh in a minute"

cat <<MSG

──────────────────────────────────────────────────────────────────────
 READY.  Leave this window open.  Do not close the laptop lid.
   Public demo URL  : $PUBLIC_URL        (AgentMesh connector + big screen)
   OpenAPI spec     : $PUBLIC_URL/openapi.json
   Remote control   : $PUBLIC_URL/control
   Dashboard        : http://localhost:4243   (only on this Mac)
   API key          : cat ~/bfsi-unleash-demo/jury/.env
 If the URL above differs from the one in the AgentMesh connector,
 update the connector's base URL and spec URL.
 Now run:  ~/bfsi-unleash-demo/jury/check.sh
──────────────────────────────────────────────────────────────────────
MSG
wait $TUNNEL_PID
echo "!!! The tunnel stopped. Press Ctrl+C and run start.sh again (the URL will change)."
wait
