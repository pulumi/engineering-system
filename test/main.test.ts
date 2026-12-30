import assert from "node:assert/strict";
import { execFile, execFileSync } from "node:child_process";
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

interface RunOptions {
  oidc?: boolean;
  cwd?: string;
  extraEnv?: Record<string, string>;
}

async function runAction(action: string, inputs: Record<string, string>, { oidc = true, cwd, extraEnv = {} }: RunOptions = {}) {
  const dir = mkdtempSync(join(tmpdir(), "action-"));
  const files = { GITHUB_OUTPUT: join(dir, "output"), GITHUB_STEP_SUMMARY: join(dir, "summary") };
  writeFileSync(files.GITHUB_OUTPUT, "");
  writeFileSync(files.GITHUB_STEP_SUMMARY, "");
  const env: Record<string, string> = { PATH: process.env.PATH ?? "", ...files, ...extraEnv };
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
    const { stdout } = await promisify(execFile)(process.execPath, [main], { env, cwd });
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

// A checkout of a Renovate branch that changed deps.txt from old to new, with a file a setup step left.
function renovateCheckout({ message = "Update a dependency", ref = "renovate/example" } = {}) {
  const cwd = mkdtempSync(join(tmpdir(), "checkout-"));
  const git = (...args: string[]) =>
    execFileSync("git", ["-c", "user.name=test", "-c", "user.email=test@example.com", ...args], { cwd, env: { PATH: process.env.PATH ?? "" }, encoding: "utf8" }).trim();
  const write = (file: string, text: string) => writeFileSync(join(cwd, file), text);
  git("init", "--quiet");
  git("remote", "add", "origin", cwd);
  write("deps.txt", "old");
  write("stale.txt", "stale");
  git("add", "--all");
  git("commit", "--quiet", "--message", "Start");
  const base = git("rev-parse", "HEAD");
  write("deps.txt", "new");
  git("commit", "--quiet", "--all", "--message", message);
  const head = git("rev-parse", "HEAD");
  write("left-by-setup.txt", "");
  const event = join(mkdtempSync(join(tmpdir(), "event-")), "event.json");
  writeFileSync(event, JSON.stringify({ pull_request: { base: { sha: base }, head: { sha: head, ref } } }));
  const runCommand = (command: string) =>
    runAction(
      "run-for-renovate",
      { command, "github-token": "read-token", "github-api-url": bot.url, url: bot.url },
      { cwd, extraEnv: { GITHUB_EVENT_PATH: event, GITHUB_REPOSITORY: "pulumi/example" } },
    );
  return { git, head, runCommand };
}

const toRepo = () => received.filter((r) => r.path.startsWith("/repos/pulumi/example/git/"));

test("run-for-renovate commits what the command changed", async () => {
  const { git, head, runCommand } = renovateCheckout({ ref: "renovate/example#2" });
  const command = "git diff HEAD -- deps.txt | grep '^+new' > made.sh; chmod +x made.sh; rm stale.txt left-by-setup.txt";
  const result = await runCommand(command);
  assert.equal(result.code, 0, result.stdout);

  const [blob, tree, commit, ref, ...rest] = toRepo();
  assert.deepEqual(rest, []);
  assert.deepEqual(blob?.body, { content: Buffer.from("+new\n").toString("base64"), encoding: "base64" });
  assert.deepEqual(tree?.body, {
    base_tree: git("rev-parse", `${head}^{tree}`),
    tree: [
      { path: "made.sh", mode: "100755", type: "blob", sha: git("hash-object", "made.sh") },
      { path: "stale.txt", mode: "100644", type: "blob", sha: null },
    ],
  });
  assert.deepEqual({ ...(commit?.body as object), tree: "" }, { message: `Run ${command}`, tree: "", parents: [head] });
  assert.equal(ref?.path, "/repos/pulumi/example/git/refs/heads/renovate/example%232");
  assert.equal(git("rev-parse", "HEAD"), head);
});

test("run-for-renovate revokes its push token once the files are added", async () => {
  const { runCommand } = renovateCheckout();
  const result = await runCommand("touch made.txt");
  assert.equal(result.code, 0, result.stdout);
  assert.deepEqual(received.at(-1), { path: "/installation/token", authorization: "Bearer stub-push-token", body: null });
  assert.doesNotMatch(result.stdout, /::warning::/);
});

test("run-for-renovate revokes its push token when it can't add the files", async () => {
  const { runCommand } = renovateCheckout({ ref: "renovate/moved" });
  const result = await runCommand("touch made.txt");
  assert.equal(result.code, 1);
  assert.match(result.stdout, /::error::GitHub answered 422/);
  assert.equal(received.at(-1)?.path, "/installation/token");
  assert.doesNotMatch(result.stdout, /::warning::/);
});

test("run-for-renovate keeps the job's OIDC variables from the command", async () => {
  const { runCommand } = renovateCheckout();
  const result = await runCommand("env | grep ^ACTIONS_ID_TOKEN || touch made.txt");
  assert.equal(result.code, 0, result.stdout);
  assert.equal((toRepo()[1]?.body as { tree: { path: string }[] }).tree[0]?.path, "made.txt");
});

test("run-for-renovate adds nothing when the command changes nothing", async () => {
  const { runCommand } = renovateCheckout();
  const result = await runCommand("true");
  assert.equal(result.code, 0, result.stdout);
  assert.deepEqual(toRepo(), []);
});

test("run-for-renovate doesn't run again on its own commit", async () => {
  const { runCommand } = renovateCheckout({ message: "Run exit 1" });
  const result = await runCommand("exit 1");
  assert.equal(result.code, 0, result.stdout);
  assert.deepEqual(received, []);
});

test("run-for-renovate builds on the pull request's own commit when another is checked out", async () => {
  const { git, head, runCommand } = renovateCheckout();
  git("commit", "--quiet", "--allow-empty", "--message", "Merge");
  const result = await runCommand("touch made.txt");
  assert.equal(result.code, 0, result.stdout);
  assert.deepEqual((toRepo()[2]?.body as { parents: string[] }).parents, [head]);
});

test("run-for-renovate does nothing on other branches", async () => {
  const { runCommand } = renovateCheckout({ ref: "someone/feature" });
  const result = await runCommand("exit 1");
  assert.equal(result.code, 0, result.stdout);
  assert.deepEqual(received, []);
});
