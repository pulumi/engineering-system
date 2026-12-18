# Review Notes

Use this with `AGENTS.md`. Keep it specific to this repository; generic review advice doesn't belong here.

## Current checks

- A template that hard-codes something its consumer controls, such as a runner or a tool's version, where an input
  with a default would do.
- Mentions of systems or requirements outside this repository's control.
- Links to pull requests, issues or other external material that isn't a hard dependency or requirement.
- Comments that aren't critical to the code's clarity and don't help consumers.
- A change consumers would notice without a changelog entry, or an entry that isn't one imperative sentence about
  what they notice.
- A third-party action not pinned to a full commit SHA.
- Workflow shell that branches, calls an API or handles errors, where an action with tests would do.
- Bundles that don't match their source.
