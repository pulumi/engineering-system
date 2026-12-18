import assert from "node:assert/strict";
import { test } from "node:test";
import { batch, enableAutoMerge, type Exec, nextVersion, openOrUpdate, parseAuthor, releasePullRequest } from "../actions/changie-release-pr/main.ts";
import type { GitHubClient } from "../lib/github.ts";

const author = { name: "github-actions[bot]", email: "41898282+github-actions[bot]@users.noreply.github.com" };

// Answers changie and git as a repository with pending entries would, recording each call.
function fakeExec(pending = true): { exec: Exec; calls: string[] } {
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
    if (call === "git ls-files --others --exclude-standard") return "notes/v1.1.0-rc.md\n.changes/v1.1.0.md";
    if (call === "git rev-parse HEAD") return "a".repeat(64);
    return "";
  };
  return { exec, calls };
}

function fakeGitHub(open: unknown[]): { github: GitHubClient; sent: [string, string, unknown][] } {
  const sent: [string, string, unknown][] = [];
  const github: GitHubClient = {
    get: async () => JSON.stringify(open),
    send: async (method, path, body) => {
      sent.push([method, path, body]);
      if (path === "/graphql") return { data: {} };
      return { number: 9, node_id: "PR_9", auto_merge: null };
    },
  };
  return { github, sent };
}

test("parseAuthor reads Name <email>", () => {
  assert.deepEqual(parseAuthor("github-actions[bot] <41898282+github-actions[bot]@users.noreply.github.com>"), author);
  assert.throws(() => parseAuthor("no email"), /Name <email>/);
});

test("nextVersion is undefined with no pending entries, and rethrows other failures", () => {
  assert.equal(nextVersion(fakeExec(false).exec), undefined);
  assert.equal(nextVersion(fakeExec().exec), "v1.1.0");
  assert.throws(() => nextVersion(() => { throw Object.assign(new Error("boom"), { stderr: "no .changie.yaml" }); }), /boom/);
});

test("batch commits the new version and finds its notes", () => {
  const { exec, calls } = fakeExec();
  assert.deepEqual(batch(exec, author), { version: "v1.1.0", notes: ".changes/v1.1.0.md", commit: "a".repeat(64) });
  assert.ok(calls.includes("changie batch auto"));
  assert.ok(calls.includes("changie merge"));
  assert.ok(calls.some((c) => c.endsWith("commit --quiet --message Release v1.1.0") && c.includes(`user.email=${author.email}`)));
});

test("batch does nothing with no pending entries", () => {
  const { exec, calls } = fakeExec(false);
  assert.equal(batch(exec, author), undefined);
  assert.deepEqual(calls, ["changie next auto"]);
});

test("openOrUpdate opens a pull request, or updates the open one", async () => {
  const opened = fakeGitHub([]);
  await openOrUpdate(opened.github, "o/r", "changie/release", "main", "Release v1.1.0", "notes");
  assert.deepEqual(opened.sent, [["POST", "/repos/o/r/pulls", { title: "Release v1.1.0", body: "notes", head: "changie/release", base: "main" }]]);

  const updated = fakeGitHub([{ number: 4 }]);
  await openOrUpdate(updated.github, "o/r", "changie/release", "main", "Release v1.1.0", "notes");
  assert.deepEqual(updated.sent, [["PATCH", "/repos/o/r/pulls/4", { title: "Release v1.1.0", body: "notes" }]]);
});

test("enableAutoMerge skips a pull request that already has it, and reports GraphQL errors", async () => {
  const { github, sent } = fakeGitHub([]);
  await enableAutoMerge(github, { number: 4, node_id: "PR_4", auto_merge: { merge_method: "squash" } }, "squash");
  assert.equal(sent.length, 0);
  await enableAutoMerge(github, { number: 4, node_id: "PR_4", auto_merge: null }, "squash");
  assert.deepEqual((sent[0]?.[2] as { variables: unknown }).variables, { id: "PR_4", method: "SQUASH" });

  const failing: GitHubClient = { get: async () => "[]", send: async () => ({ errors: [{ message: "auto-merge is off" }] }) };
  await assert.rejects(enableAutoMerge(failing, { number: 4, node_id: "PR_4", auto_merge: null }, "squash"), /auto-merge is off/);
});

const inputs: Record<string, string> = { token: "t", branch: "changie/release", base: "main", author: `${author.name} <${author.email}>`, "auto-merge": "squash" };
const getInput = (name: string) => inputs[name] ?? "";
const env = { GITHUB_REPOSITORY: "o/r", GITHUB_SERVER_URL: "https://github.com" };

test("releasePullRequest pushes the branch, opens the pull request and turns on auto-merge", async () => {
  const { exec, calls } = fakeExec();
  const { github, sent } = fakeGitHub([]);
  await releasePullRequest(getInput, env, exec, github, () => "## v1.1.0\n");
  assert.ok(calls.some((c) => c.includes("push --force --quiet https://github.com/o/r.git HEAD:refs/heads/changie/release")));
  assert.equal(sent[0]?.[0], "POST");
  assert.match((sent[0]?.[2] as { body: string }).body, /^Releases v1\.1\.0\.\n\n## v1\.1\.0\n$/);
  assert.equal(sent[1]?.[1], "/graphql");
});

test("releasePullRequest does nothing with no pending entries", async () => {
  const { exec, calls } = fakeExec(false);
  const { github, sent } = fakeGitHub([]);
  await releasePullRequest(getInput, env, exec, github);
  assert.deepEqual(calls, ["changie next auto"]);
  assert.equal(sent.length, 0);
});

test("releasePullRequest refuses an unknown merge method before touching anything", async () => {
  const { exec, calls } = fakeExec();
  await assert.rejects(releasePullRequest((n) => (n === "auto-merge" ? "fast-forward" : getInput(n)), env, exec), /auto-merge must be one of/);
  assert.equal(calls.length, 0);
});
