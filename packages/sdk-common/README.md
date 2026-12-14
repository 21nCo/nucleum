# Build and verify the app SDKs

Run from the repository root with Node.js 22.14+ and npm 11.5.1+.
The Node installation must include its bundled npm CLI at
`../lib/node_modules/npm/bin/npm-cli.js` relative to the Node executable.

```sh
npm ci --legacy-peer-deps --ignore-scripts
for sdk in memotron pointron nucleum; do
  npm --prefix "packages/sdk-$sdk" ci
done
bash packages/sdk-common/verify.sh "$(mktemp -d)"
```

Each package builds its client from the matching spec in
`services/account/openapi/`. Update the package version alongside the spec's
`info.version` and regenerate its lockfile with npm. For Pointron, update the
bare package version and its exact SDK dependency to the same version.

The verification command checks each tarball's license, runs
`npm publish --dry-run --force` to verify tarballs even after their versions
are published, and tests the installed clients against the in-memory account
service over loopback. On tag pushes, the release workflow selects one
verified tarball using `sdk-memotron-v<version>`,
`sdk-pointron-v<version>`, `sdk-nucleum-v<version>`, or `pointron-v<version>`.
Publish `sdk-pointron-v<version>` first. Before uploading a `pointron-v<version>`
tarball for publication, the workflow requires npm to report the exact matching
`@pointron/sdk` version. If the check fails, rerun the bare release workflow
after the SDK version is available on npm.
Real publication retains npm's duplicate-version check.

Before the first publish, TIDY-590 must create the `npm-release` GitHub environment,
set protection rules that restrict release tags and gate approval of the tagged
commit, and bind each npm trusted publisher to `21nCo/nucleum`, `publish-tag.yml`,
and `npm-release`. TIDY-590 also owns live endpoint checks. TIDY-587 owns the CLI
entry point for bare Pointron.
