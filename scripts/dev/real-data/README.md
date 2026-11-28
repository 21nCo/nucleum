# Real Memotron data for local dev

Turns the owner's Memotron data (production DynamoDB, read through the
read-only `memotron` CLI cache) into a JSON file that the web app restores
through **Settings → Data → Restore**. Nothing here writes to production, and
nothing here writes to a database: the restore runs in the browser.

The data is private. Keep every generated file outside the repo, never commit
it, and don't paste record contents into logs, issues or chats.

## 1. Refresh the cache (read-only)

`memotron` (`~/.local/bin/memotron`, source in
`agent/experiments/mgraph/mgraph/live.py`, config in
`agent/experiments/mgraph/.env`) only queries DynamoDB. Any command with
`--refresh` re-reads the `node`, `file`, `link` and `collection` partitions
and rewrites the owner-only cache at `~/.cache/memotron/<hash>.json.gz`:

```sh
memotron collections --refresh > /dev/null
```

The output is discarded because it lists collection names.

## 2. Build the import file

```sh
OUT=/private/tmp/real-data   # any directory outside the repo
npx tsx scripts/dev/real-data/build-import.ts --out "$OUT"
# or pass a specific cache file:
npx tsx scripts/dev/real-data/build-import.ts ~/.cache/memotron/<hash>.json.gz --out "$OUT"
```

The script:

- strips the DynamoDB keys (`PK`, `SK`, `GSI1SK`, `userId`, `spaceId`, ...),
  decodes JSON-string fields and drops `$NONE` / `None` placeholders;
- wraps the records in the legacy local backup format and runs them through
  the app's own converter and id normalizer
  (`client/persistence/legacy-backup/datafn-import.ts`);
- checks every field against the DataFn schema: numeric strings become
  numbers (this covers `view.density`), invalid values are dropped;
- drops join rows and foreign keys that point at records missing from the
  export, so the restore and the later sync push don't fail on them.

It writes `memotron-import-<time>.json` and a `.summary.json` (counts per
resource and join, skip and drop reasons, no content) into `$OUT` as
owner-only files, and prints the summary. It refuses an `$OUT` inside the
repo, creates a missing `$OUT` owner-only, and leaves the permissions of an
existing one as they are.

What the cache does not have, and therefore the import does not have:

- `view` and `property` records (and Pointron goals). Collections arrive
  without their views and property definitions, and node property values are
  skipped. The summary counts them.
- When a `link` pair has both a `DIRECT` and a `MENTION` row, the app's
  converter keeps one join row for the pair.

## 3. Restore in the app

1. Start the local stack as usual and sign in as the local dev user.
2. Open **Settings → Data → Restore** and drop the generated
   `memotron-import-<time>.json`.
3. In sync mode the restore also pushes everything to the local account
   service (clone up). Watch its log for `Push validation rejected`.

## 4. Snapshot the local databases for reuse

`services/account/.env.local` points `DATABASE_URL` and `DATAFN_DATABASE_URL`
at local Postgres on `127.0.0.1:6432` (databases `nucleum_local` and
`nucleum_sync_local`). Read the credentials from that file; don't copy them
into notes.

```sh
set -a; . services/account/.env.local; set +a
pg_dump --format=custom --no-owner --file "$OUT/nucleum_sync_local.dump" "$DATAFN_DATABASE_URL"
pg_dump --format=custom --no-owner --file "$OUT/nucleum_local.dump" "$DATABASE_URL"
```

Restore later (this replaces the local data; stop the account service first):

```sh
pg_restore --clean --if-exists --no-owner --dbname "$DATAFN_DATABASE_URL" "$OUT/nucleum_sync_local.dump"
pg_restore --clean --if-exists --no-owner --dbname "$DATABASE_URL" "$OUT/nucleum_local.dump"
```

The browser's local DataFn store is separate: after a `pg_restore`, clear the
site data (or sign out and back in) so the client pulls from the restored
database.

## File blobs (not implemented)

`file` records keep their original `url` / `thumbnailUrl`, which point at the
production S3 / R2 storage. Local copies need
`memotron export ... --download-files` (or `memotron read --download-files`),
then an upload into the local file storage and a rewrite of each file's `url`.
That step is **not implemented** here; images load only while the original
URLs stay reachable.

## Tests

```sh
cd tests && npx vitest run --maxWorkers=4 --minWorkers=1 unit/dev-scripts/memotron-import.spec.ts
```

The test uses synthetic records only.
