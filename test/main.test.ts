import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { promisify } from "node:util";
import { forbiddenChannel, type Received, startStubBot, stubOidcToken } from "./stub-bot.ts";

const received: Received[] = [];
let bot: Awaited<ReturnType<typeof startStubBot>>;
before(async () => {
  bot = await startStubBot(0, (r) => received.push(r));
});
after(() => bot.close());

async function runAction(action: string, inputs: Record<string, string>, { oidc = true } = {}) {
  const dir = mkdtempSync(join(tmpdir(), "action-"));
  const files = { GITHUB_OUTPUT: join(dir, "output"), GITHUB_STEP_SUMMARY: join(dir, "summary") };
  writeFileSync(files.GITHUB_OUTPUT, "");
  writeFileSync(files.GITHUB_STEP_SUMMARY, "");
  const env: Record<string, string> = { PATH: process.env.PATH ?? "", ...files };
  if (oidc) {
    env.ACTIONS_ID_TOKEN_REQUEST_URL = `${bot.url}/oidc?api-version=2.0`;
    env.ACTIONS_ID_TOKEN_REQUEST_TOKEN = "request-token";
  }
  for (const [name, value] of Object.entries(inputs)) {
    env[`INPUT_${name.toUpperCase()}`] = value;
  }
  const main = new URL(`../actions/${action}/dist/index.mjs`, import.meta.url).pathname;
  received.length = 0;
  try {
    const { stdout } = await promisify(execFile)(process.execPath, [main], { env });
    return {
      code: 0,
      stdout,
      output: readFileSync(files.GITHUB_OUTPUT, "utf8"),
      summary: readFileSync(files.GITHUB_STEP_SUMMARY, "utf8"),
    };
  } catch (e) {
    const { code, stdout } = e as { code: number; stdout: string };
    return { code, stdout, output: "", summary: "" };
  }
}

const toBot = () => received.filter((r) => !r.path.startsWith("/oidc"));
const sha = "0123456789abcdef0123456789abcdef01234567";

test("approve-pr gets a token, posts the approval and records it in the summary", async () => {
  const result = await runAction("approve-pr", { "pull-request": "7", commit: sha, "wait-minutes": "0", url: bot.url });
  assert.equal(result.code, 0, result.stdout);
  assert.match(result.stdout, new RegExp(`::add-mask::${stubOidcToken}`));
  assert.equal(received[0]?.authorization, "Bearer request-token");
  assert.deepEqual(toBot(), [
    { path: "/pull-requests/approvals", authorization: `Bearer ${stubOidcToken}`, body: { pullRequest: 7, commit: sha } },
  ]);
  assert.match(result.summary, /approved #7 at 0123456/);
});

test("repository-dispatch posts the event and records where it went", async () => {
  const result = await runAction("repository-dispatch", { event: "released", payload: '{"version": "1.2.3"}', url: bot.url });
  assert.equal(result.code, 0, result.stdout);
  assert.deepEqual(toBot(), [
    { path: "/repository-dispatches", authorization: `Bearer ${stubOidcToken}`, body: { event: "released", payload: { version: "1.2.3" } } },
  ]);
  assert.match(result.summary, /queued released for pulumi\/one, pulumi\/two/);
});

test("slack-message posts the message", async () => {
  const result = await runAction("slack-message", { channel: "C1", text: "hi", ping: "oncall", url: bot.url });
  assert.equal(result.code, 0, result.stdout);
  assert.deepEqual(toBot().map((r) => r.body), [{ channel: "C1", text: "hi", ping: "oncall" }]);
});

test("a refusal fails the step with pulumi-bot's message", async () => {
  const result = await runAction("slack-message", { channel: forbiddenChannel, text: "hi", url: bot.url });
  assert.equal(result.code, 1);
  assert.match(result.stdout, /::error::pulumi-bot answered 403: not allowed to post there/);
});

test("without OIDC, the step explains the missing permission", async () => {
  const result = await runAction("slack-message", { channel: "C1", text: "hi", url: bot.url }, { oidc: false });
  assert.equal(result.code, 1);
  assert.match(result.stdout, /::error::.*id-token: write/);
  assert.deepEqual(received, []);
});

test("release-by-pr-label posts to /releases with OIDC and sets outputs", async () => {
  const result = await runAction("release-by-pr-label", {
    command: "release-if-needed",
    repo: "pulumi/pulumi-aws",
    commit: sha,
    "slack-channel": "C0123456789",
    "github-token": "ghs_test",
    "github-api-url": bot.url,
    url: bot.url,
  });
  assert.equal(result.code, 0, result.stdout);
  assert.match(result.stdout, new RegExp(`::add-mask::${stubOidcToken}`));
  assert.deepEqual(
    toBot().filter((r) => r.path === "/releases"),
    [
      {
        path: "/releases",
        authorization: `Bearer ${stubOidcToken}`,
        body: { repo: "pulumi-aws", version: "minor", commit: sha, channel: "C0123456789" },
      },
    ],
  );
  assert.match(result.output, /tag<<[^\n]+\nv1\.0\.0/);
  assert.match(result.output, new RegExp(`commit<<[^\\n]+\\n${sha}`));
  assert.match(result.output, /actions-url<<[^\n]+\nhttps:\/\/github\.com\/pulumi\/pulumi-aws\/actions/);
  assert.match(result.summary, /tagged v1\.0\.0 at 0123456/);
});
