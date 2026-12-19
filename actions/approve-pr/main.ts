import * as core from "@actions/core";
import { BotAnswer, getBotToken, postToBot } from "../../lib/bot.ts";
import { defaultRetry } from "../../lib/http.ts";
import { type GetInput, run } from "../../lib/run.ts";

export interface Approval {
  pullRequest: number;
  commit: string;
}

export function approvalFromInputs(getInput: GetInput = core.getInput): Approval {
  const pullRequest = getInput("pull-request", { required: true });
  if (!/^[1-9][0-9]*$/.test(pullRequest)) {
    throw new Error(`pull-request must be a pull request's number, not ${JSON.stringify(pullRequest)}.`);
  }
  const commit = getInput("commit", { required: true });
  if (!/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(commit)) {
    throw new Error(`commit must be a full SHA-1 or SHA-256 commit hash, not ${JSON.stringify(commit)}.`);
  }
  return { pullRequest: Number(pullRequest), commit };
}

export function waitFromInputs(getInput: GetInput = core.getInput): number {
  const minutes = getInput("wait-minutes");
  if (!/^[0-9]+$/.test(minutes) || Number(minutes) > 60) {
    throw new Error(`wait-minutes must be a whole number of minutes from 0 to 60, not ${JSON.stringify(minutes)}.`);
  }
  return Number(minutes) * 60_000;
}

export interface Approved {
  merged: boolean;
  mergeCommit?: string;
}

export interface Clock {
  now: () => number;
  sleep: (ms: number) => Promise<void>;
}

const realClock: Clock = { now: Date.now, sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)) };

export const askEveryMs = 15_000;

// Asks until pulumi-bot approves, asking again while it answers 409 for checks still to finish, until waitMs has passed.
export async function approveWhenReady(ask: () => Promise<unknown>, waitMs: number, clock: Clock = realClock): Promise<Approved> {
  const deadline = clock.now() + waitMs;
  for (;;) {
    try {
      const { merged, mergeCommit } = ((await ask()) ?? {}) as { merged?: unknown; mergeCommit?: unknown };
      return { merged: merged === true, ...(typeof mergeCommit === "string" && { mergeCommit }) };
    } catch (e) {
      if (!(e instanceof BotAnswer) || e.status !== 409) {
        throw e;
      }
      if (clock.now() + askEveryMs > deadline) {
        throw new Error(`${e.message}; gave up after ${Math.round(waitMs / 60_000)} minutes.`);
      }
      core.info(`${e.message}; asking again in ${askEveryMs / 1000}s.`);
      await clock.sleep(askEveryMs);
    }
  }
}

if (import.meta.main) {
  await run(async () => {
    const approval = approvalFromInputs();
    const waitMs = waitFromInputs();
    const url = core.getInput("url", { required: true });
    // Safe to retry: asking again for the same commit adds nothing.
    const approved = await approveWhenReady(
      async () => postToBot(url, await getBotToken(), "/pull-requests/approvals", approval, { expect: 200, retry: defaultRetry }),
      waitMs,
    );
    core.setOutput("merged", String(approved.merged));
    core.setOutput("merge-commit", approved.mergeCommit ?? "");
    const merged = approved.merged ? `, and merged it${approved.mergeCommit ? ` as ${approved.mergeCommit}` : ""}` : "";
    const line = `pulumi-bot approved #${approval.pullRequest} at ${approval.commit}${merged}`;
    core.info(line);
    await core.summary.addRaw(line, true).write();
  });
}
