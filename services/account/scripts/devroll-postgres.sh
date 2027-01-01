#!/bin/sh
# Starts Postgres only while no other container uses the same data folder.
# Postgres cannot see that itself: its own lock file names a process ID, which means nothing in another container.
# The lock belongs to this process and its children, so it goes when the container stops.
lock="${PGDATA%/*}/.in-use"
exec 9>>"$lock"
if ! flock -n 9; then
  echo "Another runtime of this checkout is using .local-postgres." >&2
  exit 1
fi
echo "$NUCLEUM_LOCAL_INSTANCE" > "$lock"
exec docker-entrypoint.sh "$@"
