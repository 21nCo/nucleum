#!/usr/bin/env bash
# Source it from the workflow step that needs Caddy:
#   source tools/ci/start-caddy.sh <Caddyfile> <log file> [limit in seconds]
# Caddy stays a child of that shell: it serves until the shell exits and is stopped then.
# It listens on 127.0.0.1 only, where the step maps its hosts: some GitHub runners have their own proxy on 127.0.0.2:443,
# which blocks a listener on all addresses (https://github.com/actions/runner-images/issues/15496).
# The Caddyfile must not have a global options block of its own.
# It lists listeners with ss, not scanListenerState of @devfn/ports 0.2.4: that runs lsof without +c, which cuts process names to 9 characters, and lists nothing where lsof is missing.
# Using it would need an lsof install and a second lookup of each name by pid, on a path where the start has already failed.
# Replace ss once DEV-182 closes that gap in the package.

CADDY_CONFIG=$(cat "$1") || {
  echo "The Caddyfile $1 could not be read, so Caddy was not started."
  exit 1
}
sudo caddy run --config - --adapter caddyfile \
  < <(printf '{\n  default_bind 127.0.0.1\n}\n%s\n' "$CADDY_CONFIG") >"$2" 2>&1 &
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
  echo "Listeners on the ports Caddy needs:"
  sudo ss -Hltunp '( sport = :80 or sport = :443 or sport = :2019 )' || true
  exit 1
done
echo "Caddy was ready after $((SECONDS - CADDY_STARTED)) seconds"
