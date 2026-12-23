import assert from "node:assert/strict";
import { test } from "node:test";
import {
  cleanUpReleaseLabels,
  inputsFrom,
  postRelease,
  releaseFrom,
  releaseIfNeeded,
  type ReleaseRequest,
  type ReleaseResult,
  type ReleaseRetryOptions,
  shouldRelease,
} from "../actions/release-by-pr-label/main.ts";
import { isValidVersion, selectReleaseVersion } from "../actions/release-by-pr-label/version.ts";
import { BotAnswer } from "../lib/bot.ts";
import { type GitHubClient, GitHubError, gitHubClient } from "../lib/github.ts";
import type { GetInput } from "../lib/run.ts";
import { reply, stubHttp } from "./stub.ts";

function inputs(values: Record<string, string>): GetInput {
  return (name, options) => {
    const value = values[name] ?? "";
    if (options?.required && value === "") {
      throw new Error(`Input required and not supplied: ${name}`);
    }
    return options?.trimWhitespace === false ? value : value.trim();
  };
}

const repo = { full: "pulumi/pulumi-aws", name: "pulumi-aws" };
const sha1 = "0123456789abcdef0123456789abcdef01234567";
const sha2 = "fedcba9876543210fedcba9876543210fedcba98";
const sha256 = "0123456789abcdef".repeat(4);
const botUrl = "https://bot.example";
const fastRetry: ReleaseRetryOptions = { attempts: 4, delayMs: 10, maxRetryAfterMs: 500 };

const sampleResult: ReleaseResult = {
  tag: "v7.1.0",
  commit: sha1,
  actionsUrl: "https://github.com/pulumi/pulumi-aws/actions",
  dryRun: false,
};

function mockGitHub(
  routes: Record<string, unknown>,
  onSend: (method: string, path: string, body?: unknown) => unknown = () => ({}),
): GitHubClient & { sends: { method: string; path: string; body: unknown }[] } {
  const sends: { method: string; path: string; body: unknown }[] = [];
  return {
    sends,
    async get(path) {
      if (!(path in routes)) {
        throw new Error(`unexpected GET ${path}`);
      }
      const value = routes[path];
      if (value instanceof Error) {
        throw value;
      }
      return value === undefined ? undefined : JSON.stringify(value);
    },
    async send(method, path, body) {
      sends.push({ method, path, body });
      return onSend(method, path, body);
    },
  };
}

test("inputsFrom parses valid inputs and rejects malformed ones", () => {
  assert.deepEqual(
    inputsFrom(
      inputs({
        command: "should-release",
        repo: repo.full,
        pr: "42",
        version: "minor",
        "slack-channel": "C0123456789",
        workflow: "master",
        "github-token": "ghs_tok",
        url: botUrl,
      }),
    ),
    {
      command: "should-release",
      repo,
      pr: 42,
      version: "minor",
      slackChannel: "C0123456789",
      workflow: "master",
      githubToken: "ghs_tok",
      url: botUrl,
    },
  );
  assert.deepEqual(
    inputsFrom(inputs({ command: "release-if-needed", repo: repo.full, commit: sha256, "github-token": "ghs_tok", url: botUrl })),
    { command: "release-if-needed", repo, commit: sha256, githubToken: "ghs_tok", url: botUrl },
  );
  assert.deepEqual(
    inputsFrom(inputs({ command: "clean-up-release-labels", repo: repo.full, commit: sha1, "github-token": "ghs_tok" })),
    { command: "clean-up-release-labels", repo, commit: sha1, githubToken: "ghs_tok" },
  );

  const base = { repo: repo.full, "github-token": "ghs_tok", url: botUrl };
  assert.throws(() => inputsFrom(inputs({ ...base, command: "unknown" })), /command must be/);
  for (const badRepo of ["pulumi-aws", "a/b/c", "../repo", "pulumi/foo bar"]) {
    assert.throws(() => inputsFrom(inputs({ ...base, command: "clean-up-release-labels", repo: badRepo, commit: sha1 })), /owner\/name/, badRepo);
  }
  assert.throws(() => inputsFrom(inputs({ ...base, repo: "other-org/pulumi-aws", command: "should-release", pr: "1", version: "patch" })), /pulumi/);
  assert.throws(() => inputsFrom(inputs({ ...base, repo: "other-org/pulumi-aws", command: "release-if-needed", commit: sha1 })), /pulumi/);
  for (const badPr of ["0", "-1", "#42", "abc"]) {
    assert.throws(() => inputsFrom(inputs({ ...base, command: "should-release", pr: badPr, version: "patch" })), /pr must be/, badPr);
  }
  for (const badVersion of ["1.2.3", "v1.2", "v01.2.3", "v1.2.3-", "v1.2.3-a..b", "latest"]) {
    assert.throws(() => inputsFrom(inputs({ ...base, command: "should-release", pr: "1", version: badVersion })), /version must be/, badVersion);
  }
  for (const badCommit of ["abc123", `${sha1}0`, sha1.toUpperCase()]) {
    assert.throws(() => inputsFrom(inputs({ ...base, command: "release-if-needed", commit: badCommit })), /full SHA-1 or SHA-256/, badCommit);
  }
  assert.throws(() => inputsFrom(inputs({ ...base, command: "should-release", version: "patch" })), /required.*pr/);
  assert.throws(() => inputsFrom(inputs({ ...base, command: "release-if-needed" })), /required.*commit/);
});

test("isValidVersion and selectReleaseVersion enforce SemVer 2.0.0 and label precedence", () => {
  for (const ok of ["major", "minor", "patch", "v0.0.1", "v7.1.0", "v7.1.0-alpha.1", "v1.0.0-rc1", "v1.0.0-0", "v1.0.0-01a"]) {
    assert.equal(isValidVersion(ok), true, ok);
  }
  for (const bad of ["", "1.2.3", "v1.2", "v01.0.0", "v1.2.3-", "v1.2.3+build", "v1.0.0-01", "v1.0.0-alpha.01", "constructor", "toString", "__proto__"]) {
    assert.equal(isValidVersion(bad), false, bad);
  }

  assert.equal(selectReleaseVersion(["bug", "needs-release/invalid", "needs-release/", "needs-release/constructor"]), undefined);
  assert.equal(selectReleaseVersion(["needs-release/constructor", "needs-release/major"]), "major");
  assert.equal(selectReleaseVersion(["needs-release/patch", "needs-release/minor"]), "minor");
  assert.equal(selectReleaseVersion(["needs-release/patch", "needs-release/major", "needs-release/minor"]), "major");
  assert.equal(selectReleaseVersion(["needs-release/major", "needs-release/v0.1.0"]), "v0.1.0");
  assert.equal(selectReleaseVersion(["needs-release/v1.2.0", "needs-release/v1.10.0", "needs-release/v1.9.9"]), "v1.10.0");
  assert.equal(selectReleaseVersion(["needs-release/v1.2.0-rc.1", "needs-release/v1.2.0"]), "v1.2.0");
  assert.equal(selectReleaseVersion(["needs-release/v1.2.0-alpha.2", "needs-release/v1.2.0-alpha.10"]), "v1.2.0-alpha.10");
  assert.equal(selectReleaseVersion(["needs-release/v1.2.0-alpha", "needs-release/v1.2.0-alpha.1"]), "v1.2.0-alpha.1");
  assert.equal(selectReleaseVersion(["needs-release/v1.2.0-1", "needs-release/v1.2.0-alpha"]), "v1.2.0-alpha");
});

test("shouldRelease refuses already-labeled PRs and labels unmerged PRs without releasing", async () => {
  const labeled = mockGitHub({ "/repos/pulumi/pulumi-aws/pulls/12": { merged: false, labels: [{ name: "needs-release/patch" }] } });
  let triggered = false;
  const trigger = async () => {
    triggered = true;
    return sampleResult;
  };
  await assert.rejects(
    shouldRelease(labeled, trigger, { command: "should-release", repo, pr: 12, version: "minor", githubToken: "tok", url: botUrl }),
    /already has release label\(s\): needs-release\/patch/,
  );
  assert.equal(triggered, false);
  assert.deepEqual(labeled.sends, []);

  const unmerged = mockGitHub(
    { "/repos/pulumi/pulumi-aws/pulls/12": { merged: false, merge_commit_sha: null, labels: [] } },
    (method, path) => {
      if (method === "POST" && path === "/repos/pulumi/pulumi-aws/labels") {
        throw new GitHubError(422, path, '{"message":"Validation Failed"}');
      }
      return {};
    },
  );
  assert.equal(
    await shouldRelease(unmerged, trigger, { command: "should-release", repo, pr: 12, version: "minor", githubToken: "tok", url: botUrl }),
    undefined,
  );
  assert.equal(triggered, false);
  assert.deepEqual(unmerged.sends, [
    { method: "POST", path: "/repos/pulumi/pulumi-aws/labels", body: { name: "needs-release/minor", color: "BFD4F2" } },
    { method: "POST", path: "/repos/pulumi/pulumi-aws/issues/12/labels", body: { labels: ["needs-release/minor"] } },
  ]);
});

test("shouldRelease releases verified merged PRs, prefers workflow path over name, and supports workflow override", async () => {
  const gh = mockGitHub({
    "/repos/pulumi/pulumi-aws/pulls/12": { merged: true, merge_commit_sha: sha1, labels: [] },
    "/repos/pulumi/pulumi-aws": { default_branch: "main" },
    "/repos/pulumi/pulumi-aws/actions/workflows?per_page=100&page=1": {
      workflows: [
        { id: 10, name: "main", path: ".github/workflows/build.yml" },
        { id: 20, name: "Main CI", path: ".github/workflows/main.yml" },
      ],
    },
    "/repos/pulumi/pulumi-aws/actions/workflows/20/runs?branch=main&status=success&per_page=1": { workflow_runs: [{ head_sha: sha1 }] },
    "/repos/pulumi/pulumi-aws/actions/workflows/10/runs?branch=main&status=success&per_page=1": { workflow_runs: [{ head_sha: sha2 }] },
    [`/repos/pulumi/pulumi-aws/compare/${sha1}...${sha2}?per_page=1`]: { status: "ahead" },
  });

  const sent: ReleaseRequest[] = [];
  const capture = async (req: ReleaseRequest) => {
    sent.push(req);
    return sampleResult;
  };
  assert.deepEqual(
    await shouldRelease(gh, capture, {
      command: "should-release",
      repo,
      pr: 12,
      version: "v7.1.0",
      slackChannel: "C0123456789",
      githubToken: "tok",
      url: botUrl,
    }),
    sampleResult,
  );
  await shouldRelease(gh, capture, {
    command: "should-release",
    repo,
    pr: 12,
    version: "patch",
    workflow: "build.yml",
    githubToken: "tok",
    url: botUrl,
  });
  assert.deepEqual(sent, [
    { repo: "pulumi-aws", version: "v7.1.0", commit: sha1, channel: "C0123456789" },
    { repo: "pulumi-aws", version: "patch", commit: sha2 },
  ]);
});

test("shouldRelease defers when not yet built or when workflow lookup fails after labeling", async () => {
  const behind = mockGitHub({
    "/repos/pulumi/pulumi-aws/pulls/12": { merged: true, merge_commit_sha: sha1, labels: [] },
    "/repos/pulumi/pulumi-aws": { default_branch: "main" },
    "/repos/pulumi/pulumi-aws/actions/workflows?per_page=100&page=1": { workflows: [{ id: 5, name: "CI", path: ".github/workflows/ci.yml" }] },
    "/repos/pulumi/pulumi-aws/actions/workflows/5/runs?branch=main&status=success&per_page=1": { workflow_runs: [{ head_sha: sha2 }] },
    [`/repos/pulumi/pulumi-aws/compare/${sha1}...${sha2}?per_page=1`]: { status: "behind" },
  });
  const forbidden = mockGitHub({
    "/repos/pulumi/pulumi-aws/pulls/12": { merged: true, merge_commit_sha: sha1, labels: [] },
    "/repos/pulumi/pulumi-aws": { default_branch: "main" },
    "/repos/pulumi/pulumi-aws/actions/workflows?per_page=100&page=1": new GitHubError(403, "/workflows", "Forbidden"),
  });

  let triggered = false;
  const trigger = async () => {
    triggered = true;
    return sampleResult;
  };
  assert.equal(
    await shouldRelease(behind, trigger, { command: "should-release", repo, pr: 12, version: "minor", workflow: "ci.yml", githubToken: "tok", url: botUrl }),
    undefined,
  );
  assert.equal(
    await shouldRelease(forbidden, trigger, { command: "should-release", repo, pr: 12, version: "minor", githubToken: "tok", url: botUrl }),
    undefined,
  );
  assert.equal(triggered, false);
  assert.equal(forbidden.sends.length, 2);
});

test("releaseIfNeeded picks highest precedence label on merged PRs, skips unlabeled commits, and fails on 404", async () => {
  const gh = mockGitHub({
    [`/repos/pulumi/pulumi-aws/commits/${sha1}/pulls?per_page=100&page=1`]: [
      { merged_at: null, labels: [{ name: "needs-release/v9.9.9" }] },
      { merged_at: "2026-01-01T00:00:00Z", labels: [{ name: "needs-release/patch" }] },
      { merged_at: "2026-01-01T00:01:00Z", labels: [{ name: "needs-release/major" }, { name: "bug" }] },
    ],
    [`/repos/pulumi/pulumi-aws/commits/${sha2}/pulls?per_page=100&page=1`]: [{ merged_at: "2026-01-01T00:00:00Z", labels: [{ name: "docs" }] }],
  });

  const sent: ReleaseRequest[] = [];
  const capture = async (req: ReleaseRequest) => {
    sent.push(req);
    return sampleResult;
  };
  assert.deepEqual(
    await releaseIfNeeded(gh, capture, { command: "release-if-needed", repo, commit: sha1, slackChannel: "C0123456789", githubToken: "tok", url: botUrl }),
    sampleResult,
  );
  assert.equal(
    await releaseIfNeeded(gh, capture, { command: "release-if-needed", repo, commit: sha2, githubToken: "tok", url: botUrl }),
    undefined,
  );
  assert.deepEqual(sent, [{ repo: "pulumi-aws", version: "major", commit: sha1, channel: "C0123456789" }]);

  const missing = mockGitHub({ [`/repos/pulumi/pulumi-aws/commits/${sha1}/pulls?per_page=100&page=1`]: undefined });
  await assert.rejects(
    releaseIfNeeded(missing, capture, { command: "release-if-needed", repo, commit: sha1, githubToken: "tok", url: botUrl }),
    /GitHub returned 404/,
  );
});

test("cleanUpReleaseLabels removes needs-release labels only from ancestor merged PRs and fails on 404", async () => {
  const sha3 = "1111111111111111111111111111111111111111";
  const gh = mockGitHub(
    {
      "/repos/pulumi/pulumi-aws/labels?per_page=100&page=1": [{ name: "bug" }, { name: "needs-release/minor" }, { name: "needs-release/v7.1.0" }],
      "/repos/pulumi/pulumi-aws/issues?state=closed&labels=needs-release%2Fminor&per_page=100&page=1": [
        { number: 10 },
        { number: 11, pull_request: { merged_at: null } },
        { number: 12, pull_request: { merged_at: "2026-01-01T00:00:00Z" } },
        { number: 13, pull_request: { merged_at: "2026-01-02T00:00:00Z" } },
      ],
      "/repos/pulumi/pulumi-aws/issues?state=closed&labels=needs-release%2Fv7.1.0&per_page=100&page=1": [
        { number: 12, pull_request: { merged_at: "2026-01-01T00:00:00Z" } },
        { number: 14, pull_request: { merged_at: "2026-01-03T00:00:00Z" } },
      ],
      "/repos/pulumi/pulumi-aws/pulls/12": {
        merged: true,
        merge_commit_sha: sha1,
        labels: [{ name: "needs-release/minor" }, { name: "needs-release/v7.1.0" }, { name: "area/ec2" }],
      },
      "/repos/pulumi/pulumi-aws/pulls/13": { merged: true, merge_commit_sha: sha2, labels: [{ name: "needs-release/minor" }] },
      "/repos/pulumi/pulumi-aws/pulls/14": { merged: true, merge_commit_sha: sha3, labels: [{ name: "needs-release/v7.1.0" }] },
      [`/repos/pulumi/pulumi-aws/compare/${sha2}...${sha1}?per_page=1`]: { status: "ahead" },
      [`/repos/pulumi/pulumi-aws/compare/${sha3}...${sha1}?per_page=1`]: { status: "behind" },
    },
    (method, path) => {
      if (method === "DELETE" && path === "/repos/pulumi/pulumi-aws/issues/12/labels/needs-release%2Fv7.1.0") {
        throw new GitHubError(404, path, '{"message":"Label does not exist"}');
      }
      return undefined;
    },
  );

  assert.deepEqual(await cleanUpReleaseLabels(gh, { command: "clean-up-release-labels", repo, commit: sha1, githubToken: "tok" }), [
    { pr: 12, label: "needs-release/minor" },
    { pr: 13, label: "needs-release/minor" },
  ]);
  assert.deepEqual(
    gh.sends.map((s) => `${s.method} ${s.path}`),
    [
      "DELETE /repos/pulumi/pulumi-aws/issues/12/labels/needs-release%2Fminor",
      "DELETE /repos/pulumi/pulumi-aws/issues/12/labels/needs-release%2Fv7.1.0",
      "DELETE /repos/pulumi/pulumi-aws/issues/13/labels/needs-release%2Fminor",
    ],
  );

  const missing = mockGitHub({ "/repos/pulumi/pulumi-aws/labels?per_page=100&page=1": undefined });
  await assert.rejects(
    cleanUpReleaseLabels(missing, { command: "clean-up-release-labels", repo, commit: sha1, githubToken: "tok" }),
    /GitHub returned 404/,
  );
});

test("postRelease retries only on 429 and rejects non-429 errors without retrying", async () => {
  const http = stubHttp(reply(429, { message: "rate limited" }, "1"), reply(429, { message: "still limited" }), reply(200, sampleResult));
  assert.deepEqual(await postRelease(botUrl, "oidc-jwt", { repo: "pulumi-aws", version: "minor", commit: sha1 }, http, fastRetry), sampleResult);
  assert.equal(http.requests.length, 3);
  assert.deepEqual(http.sleeps, [500, 20]);
  assert.deepEqual(http.requests[0], {
    method: "POST",
    url: `${botUrl}/releases`,
    headers: { Authorization: "Bearer oidc-jwt", "Content-Type": "application/json" },
    body: JSON.stringify({ repo: "pulumi-aws", version: "minor", commit: sha1 }),
  });

  const http502 = stubHttp(reply(502, { message: "bad gateway" }), reply(200, sampleResult));
  await assert.rejects(postRelease(botUrl, "oidc-jwt", { repo: "pulumi-aws", version: "minor" }, http502, fastRetry), (e: unknown) => {
    assert.ok(e instanceof BotAnswer && e.status === 502);
    return true;
  });
  assert.equal(http502.requests.length, 1);

  const httpTimeout = stubHttp(new Error("no complete response within 30s"), reply(200, sampleResult));
  await assert.rejects(postRelease(botUrl, "oidc-jwt", { repo: "pulumi-aws", version: "minor" }, httpTimeout, fastRetry), /no complete response/);
  assert.equal(httpTimeout.requests.length, 1);

  const http403 = stubHttp(reply(403, { message: "repo not allowed" }));
  await assert.rejects(postRelease(botUrl, "oidc-jwt", { repo: "other", version: "patch" }, http403, fastRetry), /repo not allowed/);
  assert.equal(http403.requests.length, 1);

  const http429 = stubHttp(reply(429, { message: "limited" }), reply(429, { message: "limited" }));
  await assert.rejects(
    postRelease(botUrl, "oidc-jwt", { repo: "pulumi-aws", version: "patch" }, http429, { attempts: 2, delayMs: 10, maxRetryAfterMs: 500 }),
    /answered 429/,
  );
  assert.equal(http429.requests.length, 2);

  assert.throws(() => releaseFrom({ tag: "v1.0.0" }), /returned no release/);
});

test("gitHubClient sends DELETE without a body and throws GitHubError on non-2xx", async () => {
  const http = stubHttp(
    { status: 204, retryAfter: undefined, body: "" },
    { status: 404, retryAfter: undefined, body: '{"message":"Not Found"}' },
  );
  const gh = gitHubClient("ghs_tok", "https://api.github.example", http);
  assert.equal(await gh.send("DELETE", "/repos/o/r/issues/1/labels/foo"), undefined);
  assert.deepEqual(http.requests[0], {
    method: "DELETE",
    url: "https://api.github.example/repos/o/r/issues/1/labels/foo",
    headers: { Authorization: "Bearer ghs_tok", Accept: "application/vnd.github+json" },
    body: null,
  });
  await assert.rejects(gh.send("DELETE", "/repos/o/r/issues/1/labels/bar"), (e: unknown) => {
    assert.ok(e instanceof GitHubError && e.status === 404);
    return true;
  });
});
