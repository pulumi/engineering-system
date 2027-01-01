# Changelog

Each release of the actions and workflows in this repository. Pin a release by its full commit SHA.

## v1.6.1 - 2027-01-01

### Dependencies

- Upgrade `jdx/mise-action` to v5.8.0

## v1.6.0 - 2026-12-30

### Improvements

- Run the `run-for-renovate` and `renovate-build` command without the job's OIDC variables

## v1.5.0 - 2026-12-30

### Improvements

- Add a `renovate-build` workflow and a `run-for-renovate` action, so Renovate's updates can include files generated on your own CI runners
### Dependencies

- Upgrade `jdx/mise-action` to v5.7.1

## v1.4.1 - 2026-12-29

### Dependencies

- Upgrade `@types/node` to 24.19.5
- Upgrade `typescript` to 7.1.2
- Upgrade `jdx/mise-action` to v5.7.0

## v1.4.0 - 2026-12-24

### Improvements

- Add `release-by-pr-label`, which marks pull requests for release with labels, triggers releases through pulumi-bot, and cleans up release labels after a release

## v1.3.0 - 2026-12-23

### Improvements

- Add `repository-dispatch`, which sends an event to the repositories pulumi-bot lists for it

## v1.2.0 - 2026-12-19

### Improvements

- Give `approve-pr` a `wait-minutes` input, to keep asking while the pull request's required checks finish, and `merged` and `merge-commit` outputs

## v1.1.0 - 2026-12-19

### Improvements

- Give `approve-pr` and `slack-message` their own OIDC token, replacing `bot-auth` and their `token` inputs, which no other repository uses yet [#5](https://github.com/pulumi/engineering-system/pull/5)
- Replace `changie-check` with the `changelog` workflow, whose Update Changelog check passes with the skip label or when the base branch has no `CHANGELOG.md`
- Add the `changie-release-pr` workflow, which batches pending changelog entries into a pull request that releases them

## v1.0.1 - 2026-12-17

### Bug Fixes

- `changie-release` moves the major version tag even when GitHub has not yet listed the new release.

## v1.0.0 - 2026-12-17

### Improvements

- Add the `bot-auth`, `slack-message` and `approve-pr` actions. [#1](https://github.com/pulumi/engineering-system/pull/1)
- Add the `lint-actionlint`, `lint-zizmor`, `changie-check` and `changie-release` reusable workflows.

