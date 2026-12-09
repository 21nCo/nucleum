#!/usr/bin/env bash
set -euo pipefail

output_dir="$1"
repo="$(cd "$(dirname "$0")/../.." && pwd)"
mkdir -p "$output_dir"
output_dir="$(cd "$output_dir" && pwd)"
consumer="$(mktemp -d "${TMPDIR:-/tmp}/nucleum-sdk-check.XXXXXX")"
trap 'rm -rf "$consumer"' EXIT

tarballs=()
dry_run=(npm publish --dry-run --force --ignore-scripts)
for package_dir in sdk-memotron sdk-pointron sdk-nucleum sdk-pointron/pointron; do
  cd "$repo/packages/$package_dir"
  pack_json="$(npm pack --json --foreground-scripts=false --pack-destination "$output_dir")"
  tarball="$(node -p 'JSON.parse(require("node:fs").readFileSync(0, "utf8"))[0].filename' <<< "$pack_json")"
  tarballs+=("$output_dir/$tarball")
  tar -xOf "$output_dir/$tarball" package/LICENSE | cmp "$repo/LICENSE" -
  if [[ "$package_dir" == sdk-pointron ]]; then
    node "$repo/packages/sdk-common/publish-dry-run.test.mjs" "${dry_run[@]}" "$output_dir/$tarball"
  else
    "${dry_run[@]}" "$output_dir/$tarball"
  fi
done

cp "$repo/packages/sdk-common/"{packed-sdk.test.mjs,packed-account-sdk.test.mjs,packed-types.ts} "$consumer/"
cd "$consumer"
printf '{"private":true,"type":"module"}\n' > package.json
npm install --offline --no-package-lock --ignore-scripts --no-audit --no-fund "${tarballs[@]}"
node "$repo/packages/sdk-pointron/node_modules/typescript/bin/tsc" --noEmit --strict --skipLibCheck false --module nodenext packed-types.ts
SDK_REPO="$repo" node --test --test-timeout=15000 packed-sdk.test.mjs
cd "$repo"
node --test --test-timeout=15000 packages/sdk-common/release-tarball.test.mjs
SDK_REPO="$repo" node --import tsx --test --test-timeout=15000 "$consumer/packed-account-sdk.test.mjs"
