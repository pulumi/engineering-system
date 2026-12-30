import * as core from "@actions/core";
import { execFileSync } from "node:child_process";
import { copyFileSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BotAnswer, getBotToken, postToBot } from "../../lib/bot.ts";
import { type GitHubClient, gitHubClient } from "../../lib/github.ts";
import { defaultRetry } from "../../lib/http.ts";
import { run } from "../../lib/run.ts";

interface PullRequest {
  base: { sha: string };
  head: { sha: string; ref: string };
}

interface Change {
  path: string;
  mode: string;
  // Null for a deleted file.
  sha: string | null;
}

function gitBytes(args: string[], env: Record<string, string> = {}): Buffer {
  return execFileSync("git", args, { env: { ...process.env, ...env }, stdio: ["ignore", "pipe", "inherit"], maxBuffer: 128 * 1024 * 1024 });
}

const git = (...args: string[]) => gitBytes(args).toString().trim();

// The working tree as a Git tree, written through a copy of the index so that nothing is staged.
function snapshot(): string {
  const dir = mkdtempSync(join(tmpdir(), "index-"));
  try {
    const env = { GIT_INDEX_FILE: join(dir, "index") };
    copyFileSync(git("rev-parse", "--git-path", "index"), env.GIT_INDEX_FILE);
    gitBytes(["add", "--all", ":/"], env);
    return gitBytes(["write-tree"], env).toString().trim();
  } finally {
    rmSync(dir, { recursive: true });
  }
}

function changesBetween(before: string, after: string): Change[] {
  const fields = gitBytes(["diff-tree", "-r", "-z", "--no-renames", before, after]).toString().split("\0");
  const changes: Change[] = [];
  for (let i = 0; i + 1 < fields.length; i += 2) {
    const [oldMode = "", mode = "", , sha = "", status] = (fields[i] ?? "").slice(1).split(" ");
    const path = fields[i + 1] ?? "";
    changes.push(status === "D" ? { path, mode: oldMode, sha: null } : { path, mode, sha });
  }
  return changes;
}

// Runs the command with HEAD where the branch started, and returns what it changed.
async function runCommand(command: string, repo: string, pull: PullRequest, github: GitHubClient): Promise<Change[]> {
  const comparison = await github.get(`${repo}/compare/${pull.base.sha}...${pull.head.sha}`);
  if (!comparison) {
    throw new Error("GitHub couldn't compare the pull request with its base.");
  }
  const { merge_base_commit: start } = JSON.parse(comparison) as { merge_base_commit: { sha: string } };
  git("fetch", "--quiet", "--depth=1", "origin", start.sha);
  const before = snapshot();
  git("reset", "--quiet", "--soft", start.sha);
  const { ACTIONS_ID_TOKEN_REQUEST_URL: _url, ACTIONS_ID_TOKEN_REQUEST_TOKEN: _token, ...env } = process.env;
  try {
    execFileSync("bash", ["-eo", "pipefail", "-c", command], { stdio: "inherit", env });
  } finally {
    git("reset", "--quiet", "--soft", pull.head.sha);
  }
  // GitHub refuses to delete a file the branch doesn't have, such as one a setup step left.
  const inBranch = new Set(gitBytes(["ls-tree", "-r", "-z", "--full-tree", "--name-only", pull.head.sha]).toString().split("\0"));
  return changesBetween(before, snapshot()).filter(({ path, sha }) => sha || inBranch.has(path));
}

async function getPushToken(paths: string): Promise<string> {
  try {
    const url = core.getInput("url", { required: true });
    const answer = await postToBot(url, await getBotToken(), "/renovate/tokens", {}, { expect: 200, retry: defaultRetry });
    const { token } = answer as { token: string };
    core.setSecret(token);
    return token;
  } catch (e) {
    if (e instanceof BotAnswer && e.status === 403) {
      throw new Error(`${e.message}. If you pushed to this branch yourself, run the command and commit these files too:\n${paths}`);
    }
    throw e;
  }
}

// GitHub makes the token's App the author and signs the commit, as it does for Renovate's own.
// It isn't forced, so a branch that has changed since keeps its newer commits.
async function commit(message: string, changes: Change[], repo: string, pull: PullRequest, github: GitHubClient): Promise<void> {
  const create = async (path: string, body: unknown) => ((await github.send("POST", `${repo}/git/${path}`, body)) as { sha: string }).sha;
  const tree = [];
  for (const { path, mode, sha } of changes) {
    const submodule = mode === "160000";
    if (sha && !submodule) {
      await create("blobs", { content: gitBytes(["cat-file", "blob", sha]).toString("base64"), encoding: "base64" });
    }
    tree.push({ path, mode, type: submodule ? "commit" : "blob", sha });
  }
  const base = git("rev-parse", `${pull.head.sha}^{tree}`);
  const branch = pull.head.ref.split("/").map(encodeURIComponent).join("/");
  const commit = await create("commits", { message, tree: await create("trees", { base_tree: base, tree }), parents: [pull.head.sha] });
  await github.send("PATCH", `${repo}/git/refs/heads/${branch}`, { sha: commit, force: false });
}

async function revoke(github: GitHubClient): Promise<void> {
  try {
    await github.send("DELETE", "/installation/token");
  } catch (e) {
    core.warning(`Couldn't revoke the push token: ${e instanceof Error ? e.message : String(e)}`);
  }
}

async function runForRenovate(): Promise<void> {
  const { pull_request: pull } = JSON.parse(readFileSync(process.env.GITHUB_EVENT_PATH ?? "", "utf8")) as { pull_request?: PullRequest };
  if (!pull) {
    throw new Error("Run this in a workflow that a pull request starts.");
  }
  if (!pull.head.ref.startsWith("renovate/")) {
    core.info(`${pull.head.ref} isn't one of Renovate's branches, so there's nothing to do.`);
    return;
  }
  if (git("rev-parse", "HEAD") !== pull.head.sha) {
    // By default, actions/checkout checks out the pull request merged into its base.
    git("fetch", "--quiet", "--depth=1", "origin", pull.head.sha);
    git("checkout", "--quiet", "--detach", pull.head.sha);
  }
  const command = core.getInput("command", { required: true });
  const message = `Run ${command.split("\n")[0]}`;
  if (git("log", "-1", "--format=%s") === message) {
    core.info("The last commit is this action's own, so there's nothing to do.");
    return;
  }

  const repo = `/repos/${process.env.GITHUB_REPOSITORY}`;
  const api = core.getInput("github-api-url", { required: true });
  const changes = await runCommand(command, repo, pull, gitHubClient(core.getInput("github-token", { required: true }), api));
  if (changes.length === 0) {
    core.info("The command changed nothing, so there's nothing to add.");
    return;
  }
  const paths = changes.map(({ path }) => path).join("\n");
  const pusher = gitHubClient(await getPushToken(paths), api);
  try {
    await commit(message, changes, repo, pull, pusher);
  } finally {
    await revoke(pusher);
  }
  core.info(`Added to ${pull.head.ref}:\n${paths}`);
}

if (import.meta.main) {
  await run(runForRenovate);
}
