import * as core from "@actions/core";
import { execFileSync } from "node:child_process";
import { getBotToken, postToBot } from "../../lib/bot.ts";
import { defaultRetry } from "../../lib/http.ts";
import { type GetInput, run } from "../../lib/run.ts";

// Runs a command in the working directory and returns its output; throws with its stderr when it fails.
export type Exec = (command: string, args: string[]) => string;

const realExec: Exec = (command, args) => execFileSync(command, args, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();

// A staged blob's text, exactly as Git stored it.
export type ReadBlob = (sha: string) => string;

const realReadBlob: ReadBlob = (sha) => {
  const bytes = execFileSync("git", ["cat-file", "blob", sha], { stdio: ["ignore", "pipe", "pipe"], maxBuffer: 16 * 1024 * 1024 });
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    throw new Error(`staged blob ${sha} isn't UTF-8 text.`);
  }
};

// A file the release changes: its new text, or null to delete it.
export interface Change {
  path: string;
  content: string | null;
}

export interface Release {
  version: string;
  notes: Change;
  changes: Change[];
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

const regularFile = ["100644", "100755"];

// Each file staged against HEAD, from `git diff --cached --raw --no-renames -z`, with its text as staged.
export function changedFiles(output: string, readBlob: ReadBlob): (Change & { added: boolean })[] {
  const fields = output.split("\0").filter((f) => f !== "");
  const changes: (Change & { added: boolean })[] = [];
  for (let i = 0; i < fields.length; i += 2) {
    const [, mode, sha, status] = /^:\d{6} (\d{6}) [0-9a-f]+ ([0-9a-f]+) ([A-Z])\d*$/.exec(fields[i] ?? "") ?? [];
    const path = fields[i + 1];
    if (!mode || !sha || !status || !path) {
      throw new Error(`git listed a change this can't read: ${JSON.stringify(fields[i])}.`);
    }
    if (status === "D") {
      changes.push({ path, content: null, added: false });
    } else if ((status === "A" || status === "M") && regularFile.includes(mode)) {
      changes.push({ path, content: readBlob(sha), added: status === "A" });
    } else {
      throw new Error(`changie changed ${path} in a way a release can't send (git status ${status}, mode ${mode}).`);
    }
  }
  return changes;
}

// Batches the pending entries into the next version in the working tree, or returns undefined when none are pending.
export function batch(exec: Exec, readBlob: ReadBlob): Release | undefined {
  const version = nextVersion(exec);
  if (!version) {
    return undefined;
  }
  exec("changie", ["batch", "auto"]);
  exec("changie", ["merge"]);
  exec("git", ["add", "--all"]);
  const staged = changedFiles(exec("git", ["diff", "--cached", "--raw", "--no-renames", "-z"]), readBlob);
  const notes = staged.find((c) => c.added && (c.path.split("/").pop() ?? "").startsWith(`${version}.`));
  if (!notes) {
    throw new Error(`changie batch wrote no notes file for ${version}.`);
  }
  const changes = staged.map(({ path, content }) => ({ path, content }));
  return { version, notes: { path: notes.path, content: notes.content }, changes };
}

export type Bot = (path: string, body: unknown) => Promise<unknown>;

export interface Opened {
  pullRequest: number;
  commit: string;
}

export function openedFrom(answer: unknown): Opened {
  const { pullRequest, commit } = (answer ?? {}) as Partial<Opened>;
  if (!Number.isInteger(pullRequest) || (pullRequest as number) < 1 || typeof commit !== "string" || !/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(commit)) {
    throw new Error(`pulumi-bot opened no pull request: ${JSON.stringify(answer)}`);
  }
  return { pullRequest: pullRequest as number, commit };
}

export async function releasePullRequest(
  getInput: GetInput = core.getInput,
  exec: Exec = realExec,
  bot?: Bot,
  readBlob: ReadBlob = realReadBlob,
): Promise<void> {
  const branch = getInput("branch", { required: true });
  const url = getInput("url", { required: true });
  const parent = exec("git", ["rev-parse", "HEAD"]);
  const release = batch(exec, readBlob);
  if (!release) {
    core.notice("No changelog entries are pending, so there's nothing to release.");
    return;
  }
  const send: Bot = bot ?? (async (path, body) => postToBot(url, await getBotToken(), path, body, { expect: 200, retry: defaultRetry }));
  const notes = release.notes.content ?? "";
  // Safe to retry: pulumi-bot commits on the same parent each time and moves the branch to the newest.
  const opened = openedFrom(
    await send("/pull-requests", {
      commit: parent,
      head: branch,
      title: `Release ${release.version}`,
      body: `Releases ${release.version}.\n\n${notes.trim()}\n`,
      changes: release.changes,
    }),
  );
  core.setOutput("pull-request", String(opened.pullRequest));
  core.setOutput("commit", opened.commit);
  core.setOutput("version", release.version);
  core.notice(`Pull request #${opened.pullRequest} releases ${release.version}.`);
}

if (import.meta.main) {
  await run(() => releasePullRequest());
}
