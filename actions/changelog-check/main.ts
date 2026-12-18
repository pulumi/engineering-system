import * as core from "@actions/core";
import { readFileSync } from "node:fs";
import { type GitHubClient, gitHubClient } from "../../lib/github.ts";
import { type GetInput, run } from "../../lib/run.ts";

export interface Facts {
  baseHasChangelog: boolean;
  labels: string[];
  files: string[];
  // Each .changie.yaml on the base branch at or above a changed file's folder, by that folder ("" for the root).
  changieConfigs: Record<string, string | undefined>;
}

export interface Verdict {
  pass: boolean;
  reason: string;
}

// Where a .changie.yaml keeps entries until a release.
export function pendingDir(changieConfig: string): string | undefined {
  const value = (key: string) => new RegExp(`^${key}:[ \\t]*['"]?([^'"\\s#]+)`, "m").exec(changieConfig)?.[1]?.replace(/\/+$/, "");
  const changesDir = value("changesDir");
  const unreleasedDir = value("unreleasedDir");
  return changesDir && unreleasedDir ? `${changesDir}/${unreleasedDir}/` : undefined;
}

// A file's folder and each folder above it, deepest first: "a/b/c.yaml" gives "a/b/", "a/" and "".
export function foldersAbove(file: string): string[] {
  const parts = file.split("/").slice(0, -1);
  return parts.map((_, i) => `${parts.slice(0, parts.length - i).join("/")}/`).concat("");
}

export const defaultFolders = [".changes/unreleased/", "changelog/pending/"];

// An entry: a YAML file where the nearest .changie.yaml above it keeps entries, or in one of the default folders when
// no .changie.yaml covers it.
export function isEntry(file: string, configs: Record<string, string | undefined>, folders = defaultFolders): boolean {
  if (!/\.ya?ml$/.test(file)) {
    return false;
  }
  for (const folder of foldersAbove(file)) {
    const config = configs[folder];
    if (config !== undefined) {
      const dir = pendingDir(config);
      return dir !== undefined && file.startsWith(folder + dir);
    }
  }
  return folders.some((f) => file.startsWith(f));
}

export function verdict(facts: Facts, skipLabel: string, folders = defaultFolders): Verdict {
  if (!facts.baseHasChangelog) {
    return { pass: true, reason: "The base branch has no CHANGELOG.md." };
  }
  if (facts.labels.includes(skipLabel)) {
    return { pass: true, reason: `Labeled ${skipLabel}.` };
  }
  const found = facts.files.find((f) => f === "CHANGELOG.md" || f === "CHANGELOG_PENDING.md" || isEntry(f, facts.changieConfigs, folders));
  if (found) {
    return { pass: true, reason: `Found ${found}.` };
  }
  return { pass: false, reason: `Update CHANGELOG.md, add an entry with \`changie new\`, or label the pull request ${skipLabel}.` };
}

export interface PullRequestEvent {
  repository: string;
  number: number;
  baseRef: string;
}

// Undefined for a merge queue, whose pull requests were checked before they joined it.
export function pullRequestFrom(eventName: string, event: unknown): PullRequestEvent | undefined {
  if (eventName === "merge_group") {
    return undefined;
  }
  const pr = (event as { pull_request?: { number?: number; base?: { ref?: string; repo?: { full_name?: string } } } }).pull_request;
  if (!pr?.number || !pr.base?.ref || !pr.base.repo?.full_name) {
    throw new Error(`This checks pull requests, not ${eventName} events: call it from a pull_request workflow.`);
  }
  return { repository: pr.base.repo.full_name, number: pr.number, baseRef: pr.base.ref };
}

const maxPages = 30;

export async function gatherFacts(github: GitHubClient, pr: PullRequestEvent): Promise<Facts> {
  const repo = `/repos/${pr.repository}`;
  const ref = `?ref=${encodeURIComponent(pr.baseRef)}`;
  const baseHasChangelog = (await github.get(`${repo}/contents/CHANGELOG.md${ref}`)) !== undefined;
  const current = JSON.parse((await github.get(`${repo}/pulls/${pr.number}`)) ?? "{}") as { labels?: { name: string }[] };
  const files: string[] = [];
  for (let page = 1; page <= maxPages; page++) {
    const batch = JSON.parse((await github.get(`${repo}/pulls/${pr.number}/files?per_page=100&page=${page}`)) ?? "[]") as { filename: string }[];
    files.push(...batch.map((f) => f.filename));
    if (batch.length < 100) {
      break;
    }
  }
  const changieConfigs: Record<string, string | undefined> = {};
  for (const folder of new Set(files.filter((f) => /\.ya?ml$/.test(f)).flatMap(foldersAbove))) {
    changieConfigs[folder] = await github.get(`${repo}/contents/${folder}.changie.yaml${ref}`, "application/vnd.github.raw+json");
  }
  return { baseHasChangelog, labels: (current.labels ?? []).map((l) => l.name), files, changieConfigs };
}

export async function check(getInput: GetInput = core.getInput, env: Record<string, string | undefined> = process.env): Promise<Verdict> {
  const eventName = env.GITHUB_EVENT_NAME ?? "";
  const pr = pullRequestFrom(eventName, JSON.parse(readFileSync(env.GITHUB_EVENT_PATH ?? "", "utf8")));
  if (!pr) {
    return { pass: true, reason: "Merge queue: entries were checked on the pull request." };
  }
  const facts = await gatherFacts(gitHubClient(getInput("token", { required: true })), pr);
  const folders = getInput("default-folders")
    .split(/\s+/)
    .filter((f) => f !== "")
    .map((f) => f.replace(/\/*$/, "/"));
  return verdict(facts, getInput("skip-label", { required: true }), folders.length > 0 ? folders : defaultFolders);
}

if (import.meta.main) {
  await run(async () => {
    const { pass, reason } = await check();
    if (!pass) {
      throw new Error(reason);
    }
    core.notice(reason);
  });
}
