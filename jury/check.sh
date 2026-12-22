#!/bin/bash
# Pre-flight check: run before rehearsals and 15 minutes before the jury. Ends with a demo reset.
HERE="$(cd "$(dirname "$0")" && pwd)"
source "$HERE/.env" 2>/dev/null
URL="${1:-$(cat "$HERE/public-url.txt" 2>/dev/null)}"; [ "$URL" = local ] && URL=""
pass=0; failn=0
t() { if eval "$2" >/dev/null 2>&1; then printf '  \033[32m✔\033[0m %s\n' "$1"; pass=$((pass+1)); else printf '  \033[31m✘ %s\033[0m\n' "$1"; failn=$((failn+1)); fi; }
echo "Checking ConfigZERO  (public URL: ${URL:-none})"
t "Dashboard up on localhost:4243"                 "curl -sf http://localhost:4243/health"
t "Demo API up on localhost:4330, linked to dashboard" "curl -sf http://localhost:4330/healthz | python3 -c 'import json,sys;sys.exit(0 if json.load(sys.stdin).get(\"unleash\") else 1)'"
t "9 controllable bank flags"                       "[ \$(curl -sf http://localhost:4330/api/flags | python3 -c 'import json,sys;d=json.load(sys.stdin);print(len(d) if isinstance(d,list) else len(d.get(\"flags\",d)))') -ge 9 ]"
t "6 regional apps answering"                      "[ \$(curl -sf http://localhost:4330/api/regions | python3 -c 'import json,sys;d=json.load(sys.stdin);print(len(d) if isinstance(d,list) else len(d.get(\"regions\",d)))') -eq 6 ]"
if [ -n "$URL" ]; then
t "Public URL answers (tunnel up)"                 "curl -sf --max-time 10 $URL/healthz | python3 -c 'import json,sys;sys.exit(0 if json.load(sys.stdin).get(\"unleash\") else 1)'"
t "OpenAPI spec names the public URL"              "curl -sf --max-time 10 $URL/openapi.json | grep -q '$URL'"
t "Changes without key are refused (401)"          "[ \$(curl -s -o /dev/null -w '%{http_code}' -X POST --max-time 10 $URL/api/reset) = 401 ]"
t "Changes with key work + demo reset to start"    "[ \$(curl -s -o /dev/null -w '%{http_code}' -X POST --max-time 15 -H 'x-api-key: $DEMO_API_KEY' $URL/api/reset) = 200 ]"
fi
t "Mac on power (not battery)"                     "pmset -g batt | grep -q 'AC Power'"
echo; [ $failn -eq 0 ] && echo "ALL $pass CHECKS PASSED.$([ -n "$URL" ] && echo " Demo reset to its starting point.")" || { echo "$failn CHECK(S) FAILED. Fix before the jury."; exit 1; }
