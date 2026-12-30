# engineering-system

[![release](https://github.com/pulumi/engineering-system/actions/workflows/release.yml/badge.svg?branch=main)](https://github.com/pulumi/engineering-system/actions/workflows/release.yml)
[![approve-pr](https://github.com/pulumi/engineering-system/actions/workflows/test-approve-pr.yml/badge.svg)](https://github.com/pulumi/engineering-system/actions/workflows/test-approve-pr.yml)
[![release-by-pr-label](https://github.com/pulumi/engineering-system/actions/workflows/test-release-by-pr-label.yml/badge.svg)](https://github.com/pulumi/engineering-system/actions/workflows/test-release-by-pr-label.yml)
[![run-for-renovate](https://github.com/pulumi/engineering-system/actions/workflows/test-run-for-renovate.yml/badge.svg)](https://github.com/pulumi/engineering-system/actions/workflows/test-run-for-renovate.yml)
[![slack-message](https://github.com/pulumi/engineering-system/actions/workflows/test-slack-message.yml/badge.svg)](https://github.com/pulumi/engineering-system/actions/workflows/test-slack-message.yml)

Actions, workflows and other tooling that Pulumi's repositories share, maintained by the Engineering System team. Not
supported for outside use.

## Getting started

Actions are in [`actions/`](actions) and workflows in [`.github/workflows`](.github/workflows). Each one's file says
what it does and the inputs it takes, and this repository's own workflows use them, so they double as examples.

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

The `bundles` workflow checks the TypeScript and the bundles on every pull request. Some actions also have a
`test-<action>` workflow, which runs them on a runner against a stub pulumi-bot when a pull request touches them.

## Releasing

Each pull request adds a changelog entry with `changie new`, or is labeled `impact/no-changelog-required`. Each weekday
morning, [`release-pr`](.github/workflows/release-pr.yml) batches any pending entries into a release pull request, or
updates the one already open. Run it by hand to release sooner. Merging the pull request tags the new version and
publishes its release.

Renovate's pull requests add their own Dependencies entries.

## Renovate updates

This repository uses its own [`renovate-build`](.github/workflows/renovate-build.yml) workflow. When Renovate opens a
pull request, the `renovate-build` job in [`pull-request.yml`](.github/workflows/pull-request.yml) runs `make bundles`
and adds any rebuilt bundles to it. To do the same in your repository, copy that job, pin the workflow to a release, and
set `command` to whatever regenerates your files.
