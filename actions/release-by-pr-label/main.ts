import * as core from "@actions/core";
import { BotAnswer, getBotToken, postToBot } from "../../lib/bot.ts";
import { type GitHubClient, GitHubError, gitHubClient } from "../../lib/github.ts";
import { type HttpDeps, realHttp } from "../../lib/http.ts";
import { type GetInput, run } from "../../lib/run.ts";
import { isValidVersion, labelPrefix, selectReleaseVersion } from "./version.ts";

const maxPages = 30;
const labelColor = "BFD4F2";
const shaPattern = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;
const repoPattern = /^[A-Za-z0-9_-]+\/[A-Za-z0-9._-]+$/;

export interface RepoRef {
  full: string;
  name: string;
}

type BaseInputs = {
  repo: RepoRef;
  githubToken: string;
  githubApiUrl?: string;
};

export type ActionInputs =
  | (BaseInputs & {
      command: "should-release";
      pr: number;
      version: string;
      url: string;
      slackChannel?: string;
      workflow?: string;
    })
  | (BaseInputs & {
      command: "release-if-needed";
      commit: string;
      url: string;
      slackChannel?: string;
    })
  | (BaseInputs & {
      command: "clean-up-release-labels";
      commit: string;
    });

export interface ReleaseRequest {
  repo: string;
  version: string;
  commit?: string;
  channel?: string;
}

export interface ReleaseResult {
  tag: string;
  commit: string;
  actionsUrl: string;
  dryRun: boolean;
}

export type TriggerRelease = (request: ReleaseRequest) => Promise<ReleaseResult>;

export function inputsFrom(getInput: GetInput = core.getInput): ActionInputs {
  const command = getInput("command", { required: true });
  if (command !== "should-release" && command !== "release-if-needed" && command !== "clean-up-release-labels") {
    throw new Error(`command must be "should-release", "release-if-needed", or "clean-up-release-labels", not ${JSON.stringify(command)}.`);
  }
  const full = getInput("repo", { required: true });
  if (!repoPattern.test(full)) {
    throw new Error(`repo must be in owner/name format, not ${JSON.stringify(full)}.`);
  }
  const [owner, name] = full.split("/") as [string, string];
  if (command !== "clean-up-release-labels" && owner !== "pulumi") {
    throw new Error(`repo must be in the "pulumi" organization, not ${JSON.stringify(full)}.`);
  }
  const githubToken = getInput("github-token", { required: true });
  const githubApiUrl = getInput("github-api-url") || undefined;
  const base: BaseInputs = { repo: { full, name }, githubToken, ...(githubApiUrl && { githubApiUrl }) };

  if (command === "should-release") {
    const pr = getInput("pr", { required: true });
    if (!/^[1-9][0-9]*$/.test(pr)) {
      throw new Error(`pr must be a pull request number, not ${JSON.stringify(pr)}.`);
    }
    const version = getInput("version", { required: true });
    if (!isValidVersion(version)) {
      throw new Error(`version must be "major", "minor", "patch", or a semantic version like "v1.2.3", not ${JSON.stringify(version)}.`);
    }
    const url = getInput("url", { required: true });
    const slackChannel = getInput("slack-channel") || undefined;
    const workflow = getInput("workflow") || undefined;
    return { ...base, command, pr: Number(pr), version, url, ...(slackChannel && { slackChannel }), ...(workflow && { workflow }) };
  }

  const commit = getInput("commit", { required: true });
  if (!shaPattern.test(commit)) {
    throw new Error(`commit must be a full SHA-1 or SHA-256 commit hash, not ${JSON.stringify(commit)}.`);
  }
  if (command === "release-if-needed") {
    const url = getInput("url", { required: true });
    const slackChannel = getInput("slack-channel") || undefined;
    return { ...base, command, commit, url, ...(slackChannel && { slackChannel }) };
  }
  return { ...base, command, commit };
}

export function releaseFrom(answer: unknown): ReleaseResult {
  const { tag, commit, actionsUrl, dryRun } = (answer ?? {}) as Partial<ReleaseResult>;
  if (typeof tag !== "string" || tag === "" || typeof commit !== "string" || commit === "") {
    throw new Error(`pulumi-bot returned no release: ${JSON.stringify(answer)}`);
  }
  return { tag, commit, actionsUrl: typeof actionsUrl === "string" ? actionsUrl : "", dryRun: dryRun === true };
}

export interface ReleaseRetryOptions {
  attempts: number;
  delayMs: number;
  maxRetryAfterMs: number;
}

export const defaultReleaseRetry: ReleaseRetryOptions = {
  attempts: 5,
  delayMs: 15_000,
  maxRetryAfterMs: 120_000,
};

// Retry only HTTP 429: relative bumps are not idempotent if a 5xx or timeout happened after tagging.
export async function postRelease(
  url: string,
  token: string,
  request: ReleaseRequest,
  deps?: HttpDeps,
  retry: ReleaseRetryOptions = defaultReleaseRetry,
): Promise<ReleaseResult> {
  const sleep = deps?.sleep ?? realHttp.sleep;
  for (let attempt = 1; ; attempt++) {
    try {
      const answer = await postToBot(url, token, "/releases", request, { expect: 200 }, deps);
      return releaseFrom(answer);
    } catch (e) {
      if (!(e instanceof BotAnswer) || e.status !== 429 || attempt >= retry.attempts) {
        throw e;
      }
      const seconds = Number(e.retryAfter);
      const retryAfter = Number.isFinite(seconds) && seconds > 0 ? Math.min(seconds * 1000, retry.maxRetryAfterMs) : undefined;
      const wait = retryAfter ?? retry.delayMs * 2 ** (attempt - 1);
      core.warning(`Attempt ${attempt} of ${retry.attempts} to reach ${new URL(url).host} was rate limited (429); retrying in ${wait / 1000}s.`);
      await sleep(wait);
    }
  }
}

interface GitHubPullRequest {
  merged?: boolean;
  merged_at?: string | null;
  merge_commit_sha?: string | null;
  labels?: { name: string }[];
}

async function getAllPages<T>(github: GitHubClient, pathWithQuery: string): Promise<T[]> {
  const sep = pathWithQuery.includes("?") ? "&" : "?";
  const all: T[] = [];
  for (let page = 1; page <= maxPages; page++) {
    const raw = await github.get(`${pathWithQuery}${sep}per_page=100&page=${page}`);
    if (raw === undefined) {
      throw new Error(`GitHub returned 404 for ${pathWithQuery}.`);
    }
    const batch = JSON.parse(raw) as T[];
    all.push(...batch);
    if (batch.length < 100) {
      return all;
    }
  }
  throw new Error(`GitHub returned more than ${maxPages * 100} items for ${pathWithQuery}.`);
}

async function isAncestor(github: GitHubClient, repoFull: string, ancestorSha: string, commitSha: string): Promise<boolean> {
  if (ancestorSha === commitSha) {
    return true;
  }
  const raw = await github.get(
    `/repos/${repoFull}/compare/${encodeURIComponent(ancestorSha)}...${encodeURIComponent(commitSha)}?per_page=1`,
  );
  if (raw === undefined) {
    return false;
  }
  const { status } = JSON.parse(raw) as { status?: string };
  return status === "identical" || status === "ahead";
}

async function findLatestVerifiedCommit(
  github: GitHubClient,
  repoFull: string,
  workflowTarget?: string,
): Promise<{ defaultBranch: string; commit?: string }> {
  const repoRaw = await github.get(`/repos/${repoFull}`);
  if (repoRaw === undefined) {
    throw new Error(`Repository ${repoFull} not found.`);
  }
  const { default_branch: defaultBranch } = JSON.parse(repoRaw) as { default_branch?: string };
  if (!defaultBranch) {
    throw new Error(`Repository ${repoFull} has no default branch.`);
  }
  const target = workflowTarget ?? defaultBranch;
  const paths = new Set([target, `.github/workflows/${target}`, `.github/workflows/${target}.yml`, `.github/workflows/${target}.yaml`]);
  let byPath: { id: number } | undefined;
  let byName: { id: number } | undefined;
  for (let page = 1; page <= maxPages; page++) {
    const raw = await github.get(`/repos/${repoFull}/actions/workflows?per_page=100&page=${page}`);
    if (raw === undefined) {
      break;
    }
    const { workflows = [] } = JSON.parse(raw) as { workflows?: { id: number; name: string; path: string }[] };
    byPath ??= workflows.find((w) => paths.has(w.path));
    byName ??= workflows.find((w) => w.name === target);
    if (byPath || workflows.length < 100) {
      break;
    }
  }
  const matched = byPath ?? byName;
  if (!matched) {
    return { defaultBranch };
  }
  const runsRaw = await github.get(
    `/repos/${repoFull}/actions/workflows/${matched.id}/runs?branch=${encodeURIComponent(defaultBranch)}&status=success&per_page=1`,
  );
  if (runsRaw === undefined) {
    return { defaultBranch };
  }
  const { workflow_runs: runs = [] } = JSON.parse(runsRaw) as { workflow_runs?: { head_sha?: string }[] };
  return { defaultBranch, commit: runs[0]?.head_sha };
}

export async function shouldRelease(
  github: GitHubClient,
  trigger: TriggerRelease,
  inputs: Extract<ActionInputs, { command: "should-release" }>,
): Promise<ReleaseResult | undefined> {
  const prRaw = await github.get(`/repos/${inputs.repo.full}/pulls/${inputs.pr}`);
  if (prRaw === undefined) {
    throw new Error(`Pull request #${inputs.pr} not found in ${inputs.repo.full}.`);
  }
  const prData = JSON.parse(prRaw) as GitHubPullRequest;
  const existing = (prData.labels ?? []).map((l) => l.name).filter((name) => name.startsWith(labelPrefix));
  if (existing.length > 0) {
    throw new Error(`Pull request #${inputs.pr} already has release label(s): ${existing.join(", ")}. Remove them and try again.`);
  }

  const label = `${labelPrefix}${inputs.version}`;
  try {
    await github.send("POST", `/repos/${inputs.repo.full}/labels`, { name: label, color: labelColor });
  } catch (e) {
    if (!(e instanceof GitHubError && e.status === 422)) {
      throw e;
    }
  }
  await github.send("POST", `/repos/${inputs.repo.full}/issues/${inputs.pr}/labels`, { labels: [label] });
  core.info(`Added label ${label} to #${inputs.pr}.`);

  if (!(prData.merged || prData.merged_at) || !prData.merge_commit_sha) {
    core.info(`Pull request #${inputs.pr} is not merged yet; deferring release until built on the default branch.`);
    return undefined;
  }

  let verified: { defaultBranch: string; commit?: string };
  try {
    verified = await findLatestVerifiedCommit(github, inputs.repo.full, inputs.workflow);
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e);
    core.warning(`Could not check default-branch workflow runs after labeling #${inputs.pr} (${message}); deferring release.`);
    return undefined;
  }

  const { defaultBranch, commit: verifiedCommit } = verified;
  if (!verifiedCommit) {
    core.info(`No successful ${inputs.workflow ?? defaultBranch} workflow run found on ${defaultBranch}; deferring release.`);
    return undefined;
  }

  if (!(await isAncestor(github, inputs.repo.full, prData.merge_commit_sha, verifiedCommit))) {
    core.info(`Pull request #${inputs.pr} is not yet included in the latest verified commit (${verifiedCommit}) on ${defaultBranch}.`);
    return undefined;
  }

  return trigger({
    repo: inputs.repo.name,
    version: inputs.version,
    commit: verifiedCommit,
    ...(inputs.slackChannel && { channel: inputs.slackChannel }),
  });
}

export async function releaseIfNeeded(
  github: GitHubClient,
  trigger: TriggerRelease,
  inputs: Extract<ActionInputs, { command: "release-if-needed" }>,
): Promise<ReleaseResult | undefined> {
  const pulls = await getAllPages<GitHubPullRequest>(
    github,
    `/repos/${inputs.repo.full}/commits/${encodeURIComponent(inputs.commit)}/pulls`,
  );
  const labels = pulls.filter((pr) => pr.merged || pr.merged_at).flatMap((pr) => (pr.labels ?? []).map((l) => l.name));
  const version = selectReleaseVersion(labels);
  if (!version) {
    core.info(`No release needed for ${inputs.commit}.`);
    return undefined;
  }
  return trigger({
    repo: inputs.repo.name,
    version,
    commit: inputs.commit,
    ...(inputs.slackChannel && { channel: inputs.slackChannel }),
  });
}

export async function cleanUpReleaseLabels(
  github: GitHubClient,
  inputs: Extract<ActionInputs, { command: "clean-up-release-labels" }>,
): Promise<{ pr: number; label: string }[]> {
  const repoLabels = await getAllPages<{ name: string }>(github, `/repos/${inputs.repo.full}/labels`);
  const releaseLabels = repoLabels.map((l) => l.name).filter((name) => name.startsWith(labelPrefix));
  if (releaseLabels.length === 0) {
    core.info(`No ${labelPrefix}* labels found in ${inputs.repo.full}.`);
    return [];
  }

  const candidatePrs = new Set<number>();
  for (const label of releaseLabels) {
    const issues = await getAllPages<{ number: number; pull_request?: { merged_at?: string | null } }>(
      github,
      `/repos/${inputs.repo.full}/issues?state=closed&labels=${encodeURIComponent(label)}`,
    );
    for (const issue of issues) {
      if (issue.pull_request && issue.pull_request.merged_at !== null) {
        candidatePrs.add(issue.number);
      }
    }
  }

  const removed: { pr: number; label: string }[] = [];
  for (const prNumber of candidatePrs) {
    const prRaw = await github.get(`/repos/${inputs.repo.full}/pulls/${prNumber}`);
    if (prRaw === undefined) {
      continue;
    }
    const prData = JSON.parse(prRaw) as GitHubPullRequest;
    if (!(prData.merged || prData.merged_at) || !prData.merge_commit_sha) {
      continue;
    }
    if (!(await isAncestor(github, inputs.repo.full, prData.merge_commit_sha, inputs.commit))) {
      continue;
    }
    const toRemove = (prData.labels ?? []).map((l) => l.name).filter((name) => name.startsWith(labelPrefix));
    for (const label of toRemove) {
      try {
        await github.send("DELETE", `/repos/${inputs.repo.full}/issues/${prNumber}/labels/${encodeURIComponent(label)}`);
        removed.push({ pr: prNumber, label });
        core.info(`Removed label ${label} from #${prNumber}.`);
      } catch (e) {
        if (e instanceof GitHubError && e.status === 404) {
          continue;
        }
        throw e;
      }
    }
  }
  return removed;
}

export async function runReleaseByPrLabel(
  getInput: GetInput = core.getInput,
  github?: GitHubClient,
  trigger?: TriggerRelease,
): Promise<void> {
  const inputs = inputsFrom(getInput);
  const gh = github ?? gitHubClient(inputs.githubToken, inputs.githubApiUrl);

  if (inputs.command === "clean-up-release-labels") {
    await cleanUpReleaseLabels(gh, inputs);
    return;
  }

  const send: TriggerRelease = trigger ?? (async (request) => postRelease(inputs.url, await getBotToken(), request));
  const result =
    inputs.command === "should-release" ? await shouldRelease(gh, send, inputs) : await releaseIfNeeded(gh, send, inputs);
  if (!result) {
    return;
  }

  core.setOutput("tag", result.tag);
  core.setOutput("commit", result.commit);
  core.setOutput("actions-url", result.actionsUrl);
  const dry = result.dryRun ? " (dry run)" : "";
  const actions = result.actionsUrl ? ` (${result.actionsUrl})` : "";
  const line = `pulumi-bot tagged ${result.tag} at ${result.commit}${dry}${actions}`;
  core.info(line);
  await core.summary.addRaw(line, true).write();
}

if (import.meta.main) {
  await run(() => runReleaseByPrLabel());
}
