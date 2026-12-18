# Agent Instructions

## What this repo is

GitHub Actions (`actions/`) and reusable workflows (`.github/workflows/`) that other repositories pin by commit. The
actions are TypeScript, bundled into the committed `actions/*/dist/`.

## Tool setup

[mise](https://mise.jdx.dev/) pins the tools in `mise.toml`. Prefix commands with `mise exec --` unless mise is
activated in your shell.

## Command canon

- **Type check:** `npm run check`
- **Test:** `npm test`, which rebuilds the bundles first
- **Build the bundles:** `npm run build`
- **Lint workflows:** `actionlint` and `zizmor .`
- **Changelog entry:** `changie new --interactive=false --kind <kind> --body <message>`, with kinds from
  `.changie.yaml`

## Templates

A good template gives its consumers choice. When an action or workflow depends on something its consumer controls,
such as the runner, a tool's version or a label, make it an input with a sensible default rather than a documented
requirement, so each consumer can pin or upgrade on its own schedule.

## Where new work goes

Logic goes in a TypeScript action under `actions/`, with tests, sharing what it can through `lib/`. Workflows stay
thin: check out, set up tools, and call actions. A line or two of shell is fine as glue, but once a step branches,
calls an API or handles errors, move it into an action.

## Writing

- Don't mention systems or requirements outside this repository's control, in code, comments, docs or changelog
  entries.
- Don't link pull requests, issues or anything else external unless it's a hard dependency or requirement. Readers
  take a link as something they need to read, so add one only when that's the intent.
- Favor no comments. Add one only when it's critical to the code's clarity or helps consumers, such as on action and
  workflow inputs.
- Voice and writing style follow the [Pulumi brand guide](https://brand.pulumi.com/), then the
  [Google developer documentation style guide](https://developers.google.com/style).

## Changelog

Each pull request adds an entry unless the changelog check says it can skip one. Write one sentence in the imperative
("Add …", "Fix …") about what consumers notice, with no implementation details and no ending punctuation.

## If you change

Common cases, not a complete list. New areas don't need a row here.

| Files | Run |
| --- | --- |
| `actions/`, `lib/` or `package*.json` | `npm run build`, then commit the bundles |
| `.github/workflows/` or an `action.yml` | `actionlint` and `zizmor .` |
