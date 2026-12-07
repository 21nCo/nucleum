# Build and verify the app SDKs

Run from the repository root with Node.js 22.14+ and npm 11.5.1+.

```sh
for sdk in memotron pointron nucleum; do
  npm --prefix "packages/sdk-$sdk" ci
done
bash packages/sdk-common/verify.sh "$(mktemp -d)"
```

Each package builds its client from the matching spec in
`services/account/openapi/`. Update the package version alongside the spec's
`info.version` and regenerate its lockfile with npm. For Pointron, update the
bare package version and its exact SDK dependency to the same version.

The verification command runs `npm publish --dry-run` against each tarball and
tests a clean installation over loopback. On tag pushes, the release workflow
selects one verified tarball using `sdk-memotron-v<version>`,
`sdk-pointron-v<version>`, `sdk-nucleum-v<version>`, or `pointron-v<version>`.
Configure each npm trusted publisher for `21nCo/nucleum` and the workflow
filename `publish-tag.yml` as part of TIDY-590. That issue owns real publication
and live endpoint checks. TIDY-587 owns the CLI entry point for bare Pointron.
