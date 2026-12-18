# engineering-system

[![release](https://github.com/pulumi/engineering-system/actions/workflows/release.yml/badge.svg?branch=main)](https://github.com/pulumi/engineering-system/actions/workflows/release.yml)

Actions, workflows and other tooling that Pulumi's repositories share, maintained by the Engineering System team. Not
supported for outside use.

## Getting started

Actions are in [`actions/`](actions), and each one's `action.yml` describes what it does and the inputs it takes.
Reusable workflows are in [`.github/workflows`](.github/workflows):
[`lint-actionlint`](.github/workflows/lint-actionlint.yml) and [`lint-zizmor`](.github/workflows/lint-zizmor.yml) for
workflows and actions, and [`changie-check`](.github/workflows/changie-check.yml) and
[`changie-release`](.github/workflows/changie-release.yml) for changelogs and releases. They take tool versions from
your repository's `mise.toml` and paths from its `.changie.yaml`. This repository's own
[`pull-request`](.github/workflows/pull-request.yml) and [`release`](.github/workflows/release.yml) workflows use them.

Pin to a release's full commit SHA, with its version in a comment after it. Each release also moves a major version tag,
such as `v1`, but we don't recommend pinning to it: tags can move, so what runs can change without a pull request. The
tag helps tools like Renovate keep your pins current. [`CHANGELOG.md`](CHANGELOG.md) says what each release changed.

## Writing actions

Each action is a `main.ts` that `npm run build` bundles with its dependencies into the `dist/index.mjs` its
`action.yml` runs. The runner runs an action as it is at the pinned commit, so the bundles are committed, and CI fails
if they differ from the source: review the source, not the bundle. Use [`@actions/core`](https://github.com/actions/toolkit/tree/main/packages/core)
for the runner's protocol; shared code, such as the pulumi-bot client and its retries, is in [`lib/`](lib).
`npm run check` type-checks and `npm test` rebuilds the bundles and tests them, with Node from `mise.toml`.

Never resolve a conflict in a `dist/` file by hand: resolve the source, take either side of the bundles, and rebuild.

```sh
git checkout --theirs -- 'actions/*/dist' && npm run build && git add actions
```

Each action has its own `test-<action>` workflow, which runs it on a runner against a stub pulumi-bot, and the
`bundles` workflow checks the TypeScript and the bundles. They run only on pull requests that touch what they check.

## Releasing

Each pull request adds a changelog entry with `changie new`, or is labeled `impact/no-changelog-required`. To release,
run `changie batch auto && changie merge` on a branch and open a pull request. Merging it tags the new version and
publishes its release.

Renovate's pull requests add their own Dependencies entries.
