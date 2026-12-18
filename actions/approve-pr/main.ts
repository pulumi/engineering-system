import { appendSummary, type Env, getRequiredInput, run } from "../../lib/actions.ts";
import { postToBot, tokenFromInputs } from "../../lib/bot.ts";
import { defaultRetry } from "../../lib/http.ts";

export interface Approval {
  pullRequest: number;
  commit: string;
}

export function approvalFromInputs(env: Env): Approval {
  const pullRequest = getRequiredInput("pull-request", env);
  if (!/^[1-9][0-9]*$/.test(pullRequest)) {
    throw new Error(`pull-request must be a pull request's number, not ${JSON.stringify(pullRequest)}.`);
  }
  const commit = getRequiredInput("commit", env);
  if (!/^[0-9a-f]{40}$/.test(commit)) {
    throw new Error(`commit must be a full 40-character SHA, not ${JSON.stringify(commit)}.`);
  }
  return { pullRequest: Number(pullRequest), commit };
}

if (import.meta.main) {
  await run(async () => {
    const approval = approvalFromInputs(process.env);
    const token = await tokenFromInputs();
    // Safe to retry: asking again for the same commit adds nothing.
    await postToBot(getRequiredInput("url"), token, "/pull-requests/approvals", approval, {
      expect: 200,
      retry: defaultRetry,
    });
    const line = `pulumi-bot approved #${approval.pullRequest} at ${approval.commit}`;
    console.log(line);
    appendSummary(line);
  });
}
