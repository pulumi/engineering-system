import * as core from "@actions/core";
import { getBotToken, postToBot } from "../../lib/bot.ts";
import { defaultRetry } from "../../lib/http.ts";
import { type GetInput, run } from "../../lib/run.ts";

export interface Dispatch {
  event: string;
  payload: Record<string, unknown>;
}

export function dispatchFromInputs(getInput: GetInput = core.getInput): Dispatch {
  return { event: getInput("event", { required: true }), payload: payloadFrom(getInput("payload")) };
}

function payloadFrom(text: string): Record<string, unknown> {
  let payload: unknown;
  try {
    payload = JSON.parse(text);
  } catch {
    // Falls through to the error below.
  }
  if (typeof payload !== "object" || payload === null || Array.isArray(payload)) {
    throw new Error(`payload must be a JSON object, not ${JSON.stringify(text)}.`);
  }
  return payload as Record<string, unknown>;
}

if (import.meta.main) {
  await run(async () => {
    const dispatch = dispatchFromInputs();
    const url = core.getInput("url", { required: true });
    const answer = await postToBot(url, await getBotToken(), "/repository-dispatches", dispatch, { expect: 202, retry: defaultRetry });
    const { targets } = answer as { targets: string[] };
    const line = `pulumi-bot queued ${dispatch.event} for ${targets.join(", ")}`;
    core.info(line);
    await core.summary.addRaw(line, true).write();
  });
}
