import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { batch, type Bot, changedFiles, type Exec, nextVersion, openedFrom, releasePullRequest } from "../actions/changie-release-pr/main.ts";

const parent = "a".repeat(64);
const made = "c".repeat(64);
const sha = (n: number) => String(n).repeat(64);
const blobs: Record<string, string> = { [sha(1)]: "# Changelog\n\n## v1.1.0\n", [sha(2)]: "## v1.1.0\n", [sha(3)]: "draft\n", [sha(4)]: "{}\n" };
const readBlob = (s: string) => blobs[s] ?? assert.fail(`read blob ${s}`);
const zero = "0".repeat(64);
const entry = (from: string, to: string, blob: string, status: string, path: string) => `:${from} ${to} ${zero} ${blob} ${status}\0${path}\0`;
const staged = [
  entry("100644", "100644", sha(1), "M", "CHANGELOG.md"),
  entry("100644", "000000", zero, "D", ".changes/unreleased/Fix-1.yaml"),
  entry("100644", "100644", sha(4), "M", "docs/v1.1.0.json"),
  entry("000000", "100644", sha(3), "A", "notes/v1.1.0-rc.md"),
  entry("000000", "100644", sha(2), "A", ".changes/v1.1.0.md"),
].join("");

// Answers changie and git as a repository with pending entries would, recording each call.
function fakeExec(pending = true, diff = staged): { exec: Exec; calls: string[] } {
  const calls: string[] = [];
  const exec: Exec = (command, args) => {
    const call = `${command} ${args.join(" ")}`;
    calls.push(call);
    if (call === "changie next auto") {
      if (!pending) {
        throw Object.assign(new Error("Command failed"), { stderr: "Error: no unreleased changes found for automatic bumping\n" });
      }
      return "v1.1.0";
    }
    if (call === "git diff --cached --raw --no-renames -z") return diff;
    if (call === "git rev-parse HEAD") return parent;
    return "";
  };
  return { exec, calls };
}

function fakeBot(answer: unknown = { opened: true, pullRequest: 9, commit: made }): { bot: Bot; sent: [string, unknown][] } {
  const sent: [string, unknown][] = [];
  return { bot: async (path, body) => (sent.push([path, body]), answer), sent };
}

test("nextVersion is undefined with no pending entries, and rethrows other failures", () => {
  assert.equal(nextVersion(fakeExec(false).exec), undefined);
  assert.equal(nextVersion(fakeExec().exec), "v1.1.0");
  assert.throws(() => nextVersion(() => { throw Object.assign(new Error("boom"), { stderr: "no .changie.yaml" }); }), /boom/);
});

test("changedFiles sends each staged file's blob, and deletes removed ones", () => {
  assert.deepEqual(changedFiles(staged, readBlob), [
    { path: "CHANGELOG.md", content: "# Changelog\n\n## v1.1.0\n", added: false },
    { path: ".changes/unreleased/Fix-1.yaml", content: null, added: false },
    { path: "docs/v1.1.0.json", content: "{}\n", added: false },
    { path: "notes/v1.1.0-rc.md", content: "draft\n", added: true },
    { path: ".changes/v1.1.0.md", content: "## v1.1.0\n", added: true },
  ]);
  assert.deepEqual(changedFiles("", readBlob), []);
});

test("changedFiles refuses what isn't a regular file, without reading it", () => {
  const unread = () => assert.fail("read a blob it should refuse");
  assert.throws(() => changedFiles(entry("000000", "120000", sha(1), "A", "notes/v1.1.0.md"), unread), /mode 120000/);
  assert.throws(() => changedFiles(entry("000000", "160000", sha(1), "A", "vendor"), unread), /mode 160000/);
  assert.throws(() => changedFiles(entry("100644", "120000", sha(1), "T", "CHANGELOG.md"), unread), /git status T/);
  assert.throws(() => changedFiles(":100644 100644 x\0CHANGELOG.md\0", unread), /can't read/);
  assert.throws(() => changedFiles(entry("100644", "100644", sha(1), "M", "").slice(0, -1), unread), /can't read/);
});

test("batch stages the new version and takes its notes from the files it added", () => {
  const { exec, calls } = fakeExec();
  const release = batch(exec, readBlob);
  assert.equal(release?.version, "v1.1.0");
  assert.deepEqual(release?.notes, { path: ".changes/v1.1.0.md", content: "## v1.1.0\n" });
  assert.equal(release?.changes.length, 5);
  assert.deepEqual(calls.slice(1, 4), ["changie batch auto", "changie merge", "git add --all"]);
  assert.ok(!calls.some((c) => c.includes("commit") || c.includes("push")));
});

test("batch fails when the only file named for the version was changed rather than added", () => {
  const diff = entry("100644", "100644", sha(4), "M", "docs/v1.1.0.json");
  assert.throws(() => batch(fakeExec(true, diff).exec, readBlob), /no notes file/);
});

test("batch does nothing with no pending entries", () => {
  const { exec, calls } = fakeExec(false);
  assert.equal(batch(exec, readBlob), undefined);
  assert.deepEqual(calls, ["changie next auto"]);
});

test("openedFrom needs a pull request's number and a full commit SHA", () => {
  assert.deepEqual(openedFrom({ opened: true, pullRequest: 9, commit: made }), { pullRequest: 9, commit: made });
  for (const answer of [{ commit: made }, { pullRequest: 9 }, { pullRequest: 0, commit: made }, { pullRequest: 1.5, commit: made }, { pullRequest: 9, commit: "c" }, undefined]) {
    assert.throws(() => openedFrom(answer), /opened no pull request/, JSON.stringify(answer));
  }
});

const inputs: Record<string, string> = { branch: "changie/release", url: "https://bot.example" };
const getInput = (name: string) => inputs[name] ?? "";

test("releasePullRequest sends the release on the checked-out commit, and outputs what pulumi-bot made", async () => {
  const output = join(mkdtempSync(join(tmpdir(), "release-pr-")), "output");
  writeFileSync(output, "");
  process.env.GITHUB_OUTPUT = output;
  try {
    const { bot, sent } = fakeBot();
    await releasePullRequest(getInput, fakeExec().exec, bot, readBlob);
    assert.deepEqual(sent, [["/pull-requests", {
      commit: parent,
      head: "changie/release",
      title: "Release v1.1.0",
      body: "Releases v1.1.0.\n\n## v1.1.0\n",
      changes: changedFiles(staged, readBlob).map(({ path, content }) => ({ path, content })),
    }]]);
  } finally {
    delete process.env.GITHUB_OUTPUT;
  }
  const values = Object.fromEntries([...readFileSync(output, "utf8").matchAll(/^(.+?)<<(.+)\n([\s\S]*?)\n\2$/gm)].map((m) => [m[1], m[3]]));
  assert.deepEqual(values, { "pull-request": "9", commit: made, version: "v1.1.0" });
});

test("releasePullRequest fails when pulumi-bot opens nothing", async () => {
  await assert.rejects(releasePullRequest(getInput, fakeExec().exec, fakeBot({ opened: true }).bot, readBlob), /opened no pull request/);
});

test("releasePullRequest does nothing with no pending entries", async () => {
  const { exec, calls } = fakeExec(false);
  const { bot, sent } = fakeBot();
  await releasePullRequest(getInput, exec, bot, readBlob);
  assert.deepEqual(calls, ["git rev-parse HEAD", "changie next auto"]);
  assert.equal(sent.length, 0);
});
