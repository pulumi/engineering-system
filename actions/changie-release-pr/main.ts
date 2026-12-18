import * as core from "@actions/core";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { type GitHubClient, gitHubClient } from "../../lib/github.ts";
import { type GetInput, run } from "../../lib/run.ts";

// Runs a command in the working directory and returns its output; throws with its stderr when it fails.
export type Exec = (command: string, args: string[]) => string;

const realExec: Exec = (command, args) => execFileSync(command, args, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();

export interface Release {
  version: string;
  notes: string;
  commit: string;
}

export interface Author {
  name: string;
  email: string;
}

export function parseAuthor(value: string): Author {
  const match = /^(.+?)\s*<([^<>\s]+)>$/.exec(value.trim());
  if (!match?.[1] || !match[2]) {
    throw new Error(`author must look like "Name <email>", not ${JSON.stringify(value)}.`);
  }
  return { name: match[1], email: match[2] };
}

// The next version, or undefined when no entries are pending.
export function nextVersion(exec: Exec): string | undefined {
  try {
    return exec("changie", ["next", "auto"]);
  } catch (e) {
    const stderr = String((e as { stderr?: unknown }).stderr ?? (e as Error).message);
    if (stderr.includes("no unreleased changes")) {
      return undefined;
    }
    throw e;
  }
}

// Batches the pending entries into the next version and commits it, or returns undefined when none are pending.
export function batch(exec: Exec, author: Author): Release | undefined {
  const version = nextVersion(exec);
  if (!version) {
    return undefined;
  }
  exec("changie", ["batch", "auto"]);
  exec("changie", ["merge"]);
  const notes = exec("git", ["ls-files", "--others", "--exclude-standard"])
    .split("\n")
    .find((f) => (f.split("/").pop() ?? "").startsWith(`${version}.`));
  if (!notes) {
    throw new Error(`changie batch wrote no notes file for ${version}.`);
  }
  exec("git", ["add", "--all"]);
  exec("git", ["-c", `user.name=${author.name}`, "-c", `user.email=${author.email}`, "commit", "--quiet", "--message", `Release ${version}`]);
  return { version, notes, commit: exec("git", ["rev-parse", "HEAD"]) };
}

export function push(exec: Exec, server: string, repository: string, token: string, branch: string): void {
  const auth = Buffer.from(`x-access-token:${token}`).toString("base64");
  core.setSecret(auth);
  exec("git", ["-c", `http.${server}/.extraheader=AUTHORIZATION: basic ${auth}`, "push", "--force", "--quiet", `${server}/${repository}.git`, `HEAD:refs/heads/${branch}`]);
}

interface PullRequest {
  number: number;
  node_id: string;
  auto_merge: unknown;
}

// Opens the release pull request, or updates the one already open from the branch.
export async function openOrUpdate(github: GitHubClient, repository: string, branch: string, base: string, title: string, body: string): Promise<PullRequest> {
  const owner = repository.split("/")[0];
  const query = `head=${encodeURIComponent(`${owner}:${branch}`)}&base=${encodeURIComponent(base)}&state=open`;
  const open = JSON.parse((await github.get(`/repos/${repository}/pulls?${query}`)) ?? "[]") as PullRequest[];
  if (open[0]) {
    return (await github.send("PATCH", `/repos/${repository}/pulls/${open[0].number}`, { title, body })) as PullRequest;
  }
  return (await github.send("POST", `/repos/${repository}/pulls`, { title, body, head: branch, base })) as PullRequest;
}

export async function enableAutoMerge(github: GitHubClient, pr: PullRequest, method: string): Promise<void> {
  if (pr.auto_merge) {
    return;
  }
  const answer = (await github.send("POST", "/graphql", {
    query: "mutation($id: ID!, $method: PullRequestMergeMethod!) { enablePullRequestAutoMerge(input: {pullRequestId: $id, mergeMethod: $method}) { clientMutationId } }",
    variables: { id: pr.node_id, method: method.toUpperCase() },
  })) as { errors?: { message: string }[] };
  if (answer.errors?.length) {
    throw new Error(`GitHub didn't turn on auto-merge for #${pr.number}: ${answer.errors.map((e) => e.message).join("; ")}`);
  }
}

const mergeMethods = ["merge", "squash", "rebase"];

export async function releasePullRequest(
  getInput: GetInput = core.getInput,
  env: Record<string, string | undefined> = process.env,
  exec: Exec = realExec,
  github?: GitHubClient,
  readFile: (path: string) => string = (path) => readFileSync(path, "utf8"),
): Promise<void> {
  const token = getInput("token", { required: true });
  const branch = getInput("branch", { required: true });
  const base = getInput("base", { required: true });
  const author = parseAuthor(getInput("author", { required: true }));
  const autoMerge = getInput("auto-merge");
  if (autoMerge && !mergeMethods.includes(autoMerge)) {
    throw new Error(`auto-merge must be one of ${mergeMethods.join(", ")}, or empty, not ${JSON.stringify(autoMerge)}.`);
  }
  const repository = env.GITHUB_REPOSITORY ?? "";
  const release = batch(exec, author);
  if (!release) {
    core.notice("No changelog entries are pending, so there's nothing to release.");
    return;
  }
  push(exec, env.GITHUB_SERVER_URL ?? "https://github.com", repository, token, branch);
  const client = github ?? gitHubClient(token);
  const body = `Releases ${release.version}.\n\n${readFile(release.notes).trim()}\n`;
  const pr = await openOrUpdate(client, repository, branch, base, `Release ${release.version}`, body);
  if (autoMerge) {
    await enableAutoMerge(client, pr, autoMerge);
  }
  core.setOutput("pull-request", String(pr.number));
  core.setOutput("commit", release.commit);
  core.setOutput("version", release.version);
  core.notice(`Pull request #${pr.number} releases ${release.version}.`);
}

if (import.meta.main) {
  await run(() => releasePullRequest());
}
