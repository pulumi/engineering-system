// Runs each action's main.ts as the runner does, in a fresh node with INPUT_ variables, against a stub pulumi-bot.
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { promisify } from "node:util";
import { forbiddenChannel, type Received, startStubBot } from "./stub-bot.ts";

const received: Received[] = [];
let bot: Awaited<ReturnType<typeof startStubBot>>;
before(async () => {
  bot = await startStubBot(0, (r) => received.push(r));
});
after(() => bot.close());

async function runAction(action: string, inputs: Record<string, string>) {
  const dir = mkdtempSync(join(tmpdir(), "action-"));
  const files = { GITHUB_OUTPUT: join(dir, "output"), GITHUB_STEP_SUMMARY: join(dir, "summary") };
  writeFileSync(files.GITHUB_OUTPUT, "");
  writeFileSync(files.GITHUB_STEP_SUMMARY, "");
  const env: Record<string, string> = { PATH: process.env.PATH ?? "", ...files };
  for (const [name, value] of Object.entries(inputs)) {
    env[`INPUT_${name.toUpperCase()}`] = value;
  }
  const main = new URL(`../actions/${action}/main.ts`, import.meta.url).pathname;
  received.length = 0;
  try {
    const { stdout } = await promisify(execFile)(process.execPath, [main], { env });
    return { code: 0, stdout, summary: readFileSync(files.GITHUB_STEP_SUMMARY, "utf8") };
  } catch (e) {
    const { code, stdout } = e as { code: number; stdout: string };
    return { code, stdout, summary: "" };
  }
}

const sha = "0123456789abcdef0123456789abcdef01234567";

test("approve-pr posts the approval and records it in the summary", async () => {
  const result = await runAction("approve-pr", { token: "tok", "pull-request": "7", commit: sha, url: bot.url });
  assert.equal(result.code, 0, result.stdout);
  assert.match(result.stdout, /::add-mask::tok/);
  assert.deepEqual(received, [{ path: "/pull-requests/approvals", authorization: "Bearer tok", body: { pullRequest: 7, commit: sha } }]);
  assert.match(result.summary, /approved #7 at 0123456/);
});

test("slack-message posts the message", async () => {
  const result = await runAction("slack-message", { token: "tok", channel: "C1", text: "hi", ping: "oncall", url: bot.url });
  assert.equal(result.code, 0, result.stdout);
  assert.deepEqual(received.map((r) => r.body), [{ channel: "C1", text: "hi", ping: "oncall" }]);
});

test("a refusal fails the step with pulumi-bot's message", async () => {
  const result = await runAction("slack-message", { token: "tok", channel: forbiddenChannel, text: "hi", url: bot.url });
  assert.equal(result.code, 1);
  assert.match(result.stdout, /::error::pulumi-bot answered 403: not allowed to post there/);
});

test("without a token or OIDC, the step explains the missing permission", async () => {
  const result = await runAction("slack-message", { channel: "C1", text: "hi", url: bot.url });
  assert.equal(result.code, 1);
  assert.match(result.stdout, /::error::.*id-token: write/);
  assert.deepEqual(received, []);
});
