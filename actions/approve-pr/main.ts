import * as core from "@actions/core";
import { getBotToken, postToBot } from "../../lib/bot.ts";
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

if (import.meta.main) {
  await run(async () => {
    const approval = approvalFromInputs();
    // Safe to retry: asking again for the same commit adds nothing.
    await postToBot(core.getInput("url", { required: true }), await getBotToken(), "/pull-requests/approvals", approval, {
      expect: 200,
      retry: defaultRetry,
    });
    const line = `pulumi-bot approved #${approval.pullRequest} at ${approval.commit}`;
    core.info(line);
    await core.summary.addRaw(line, true).write();
  });
}
