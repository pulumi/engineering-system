import assert from "node:assert/strict";
import { test } from "node:test";
import { type Facts, foldersAbove, gatherFacts, isEntry, pendingDir, pullRequestFrom, verdict } from "../actions/changelog-check/main.ts";
import type { GitHubClient } from "../lib/github.ts";

const facts = (over: Partial<Facts>): Facts => ({ baseHasChangelog: true, labels: [], files: [], changieConfigs: {}, ...over });
const skip = "impact/no-changelog-required";

const service = "changesDir: changelog\nunreleasedDir: pending\n";

test("pendingDir reads .changie.yaml, quoted or not", () => {
  assert.equal(pendingDir(service), "changelog/pending/");
  assert.equal(pendingDir("changesDir: '.changes'\nunreleasedDir: \"unreleased/\" # entries\n"), ".changes/unreleased/");
  assert.equal(pendingDir("kinds: []\n"), undefined);
});

test("foldersAbove lists a file's folders, deepest first", () => {
  assert.deepEqual(foldersAbove("a/b/c.yaml"), ["a/b/", "a/", ""]);
  assert.deepEqual(foldersAbove("c.yaml"), [""]);
});

test("isEntry follows the nearest .changie.yaml, nested ones included", () => {
  const configs = { "": service, "cmd/agent/": service, "cmd/agent/changelog/pending/": undefined, "cmd/agent/changelog/": undefined, "cmd/": undefined };
  assert.equal(isEntry("changelog/pending/a.yaml", configs), true);
  assert.equal(isEntry("cmd/agent/changelog/pending/b.yaml", configs), true);
  assert.equal(isEntry("cmd/changelog/pending/c.yaml", configs), false, "the root's config covers only its own folder");
  assert.equal(isEntry(".changes/unreleased/d.yaml", configs), false);
  assert.equal(isEntry("changelog/pending/.gitkeep", configs), false);
});

test("isEntry takes the default folders only where no .changie.yaml covers the file", () => {
  const none = { ".changes/unreleased/": undefined, ".changes/": undefined, "changelog/pending/": undefined, "changelog/": undefined, "": undefined };
  assert.equal(isEntry(".changes/unreleased/a.yaml", none), true);
  assert.equal(isEntry("changelog/pending/a.yaml", none), true);
  assert.equal(isEntry("changelog/pending/a.yaml", none, ["notes/"]), false);
  assert.equal(isEntry(".changes/unreleased/a.yaml", { ...none, "": service }), false);
});

test("verdict passes a base branch with no CHANGELOG.md", () => {
  assert.equal(verdict(facts({ baseHasChangelog: false }), skip).pass, true);
});

test("verdict passes the skip label", () => {
  assert.deepEqual(verdict(facts({ labels: ["dependencies", skip] }), skip), { pass: true, reason: `Labeled ${skip}.` });
});

test("verdict passes CHANGELOG.md, CHANGELOG_PENDING.md or a changie entry", () => {
  for (const file of ["CHANGELOG.md", "CHANGELOG_PENDING.md"]) {
    assert.equal(verdict(facts({ files: ["src/a.ts", file] }), skip).pass, true, file);
  }
  assert.equal(verdict(facts({ files: ["changelog/pending/x.yaml"], changieConfigs: { "": service } }), skip).pass, true);
});

test("verdict fails without one", () => {
  const v = verdict(facts({ files: ["src/a.ts", "docs/CHANGELOG.md", "notes/x.yaml"], changieConfigs: { "notes/": undefined, "": undefined } }), skip);
  assert.equal(v.pass, false);
  assert.match(v.reason, /Update CHANGELOG\.md, add an entry with `changie new`, or label the pull request impact\/no-changelog-required/);
});

test("pullRequestFrom reads the pull request and skips a merge queue", () => {
  const event = { pull_request: { number: 7, base: { ref: "main", repo: { full_name: "o/r" } } } };
  assert.deepEqual(pullRequestFrom("pull_request", event), { repository: "o/r", number: 7, baseRef: "main" });
  assert.deepEqual(pullRequestFrom("pull_request_target", event), { repository: "o/r", number: 7, baseRef: "main" });
  assert.equal(pullRequestFrom("merge_group", {}), undefined);
  assert.throws(() => pullRequestFrom("push", {}), /not push events/);
});

test("gatherFacts reads the base branch, current labels and every page of files", async () => {
  const asked: string[] = [];
  const page = (n: number, from: number) => JSON.stringify(Array.from({ length: n }, (_, i) => ({ filename: from + i === 0 ? "sub/c/p/e.yaml" : `f${from + i}` })));
  const github: GitHubClient = {
    get: async (path) => {
      asked.push(path);
      if (path.includes("CHANGELOG.md")) return "# Changelog";
      if (path.endsWith("/contents/sub/.changie.yaml?ref=release%2F1.x")) return "changesDir: c\nunreleasedDir: p\n";
      if (path.includes(".changie.yaml")) return undefined;
      if (path.endsWith("/pulls/7")) return JSON.stringify({ labels: [{ name: skip }] });
      if (path.endsWith("&page=1")) return page(100, 0);
      if (path.endsWith("&page=2")) return page(3, 100);
      throw new Error(`unexpected ${path}`);
    },
    send: async () => {
      throw new Error("unexpected send");
    },
  };
  const f = await gatherFacts(github, { repository: "o/r", number: 7, baseRef: "release/1.x" });
  assert.equal(f.baseHasChangelog, true);
  assert.deepEqual(f.labels, [skip]);
  assert.deepEqual(f.changieConfigs, { "sub/c/p/": undefined, "sub/c/": undefined, "sub/": "changesDir: c\nunreleasedDir: p\n", "": undefined });
  assert.equal(verdict({ ...f, labels: [] }, skip).pass, true);
  assert.equal(f.files.length, 103);
  assert.ok(asked.includes("/repos/o/r/contents/CHANGELOG.md?ref=release%2F1.x"));
});
