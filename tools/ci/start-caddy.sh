#!/usr/bin/env bash
# Source it from the workflow step that needs Caddy:
#   source tools/ci/start-caddy.sh <Caddyfile> <log file> [limit in seconds]
# Caddy stays a child of that shell: it serves until the shell exits and is stopped then.

sudo caddy run --config "$1" --adapter caddyfile >"$2" 2>&1 &
CADDY_PID=$!
cleanup() {
  curl -fsS --max-time 5 -X POST http://127.0.0.1:2019/stop >/dev/null 2>&1 || true
  if ps -p "$CADDY_PID" >/dev/null 2>&1; then
    sudo kill "$CADDY_PID" >/dev/null 2>&1 || true
    wait "$CADDY_PID" >/dev/null 2>&1 || true
  fi
}
trap cleanup EXIT

CADDY_STARTED=$SECONDS
CADDY_LIMIT=${3:-60}
until [ $((SECONDS - CADDY_STARTED)) -lt "$CADDY_LIMIT" ] &&
  curl -sf --max-time 1 http://127.0.0.1:2019/config/ >/dev/null; do
  if ! ps -p "$CADDY_PID" >/dev/null 2>&1; then
    CADDY_STATE="The Caddy process has exited"
  elif [ $((SECONDS - CADDY_STARTED)) -ge "$CADDY_LIMIT" ]; then
    CADDY_STATE="The Caddy process still runs after $CADDY_LIMIT seconds"
  else
    sleep 1
    continue
  fi
  echo "Caddy admin API did not become ready on 127.0.0.1:2019. $CADDY_STATE. Caddy log:"
  cat "$2"
  exit 1
done
echo "Caddy was ready after $((SECONDS - CADDY_STARTED)) seconds"
