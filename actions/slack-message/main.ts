import * as core from "@actions/core";
import { getBotToken, postToBot } from "../../lib/bot.ts";
import { type RetryOptions, worstCaseMs } from "../../lib/http.ts";
import { type GetInput, run } from "../../lib/run.ts";

export interface SlackMessage {
  channel: string;
  text: string;
  ping?: "oncall" | { ops: string };
  key?: string;
  cooldownSeconds?: number;
}

export function messageFromInputs(getInput: GetInput = core.getInput): SlackMessage {
  // getInput checks required before trimming, so it would accept whitespace-only text.
  const text = getInput("text", { trimWhitespace: false });
  if (text.trim() === "") {
    throw new Error("Input required and not supplied: text");
  }
  const message: SlackMessage = { channel: getInput("channel", { required: true }), text };
  const ping = getInput("ping");
  if (ping !== "") {
    message.ping = ping === "oncall" ? "oncall" : { ops: ping };
  }
  const key = getInput("key");
  if (key !== "") {
    message.key = key;
  }
  const cooldown = getInput("cooldown-seconds");
  if (cooldown !== "") {
    if (!/^[0-9]+$/.test(cooldown)) {
      throw new Error(`cooldown-seconds must be a whole number of seconds, not ${JSON.stringify(cooldown)}.`);
    }
    message.cooldownSeconds = Number(cooldown);
  }
  return message;
}

// pulumi-bot's cooldown when the request names none.
const defaultCooldownSeconds = 300;

const slackRetry: RetryOptions = { attempts: 4, delayMs: 2_000, timeoutMs: 15_000, maxRetryAfterMs: 30_000 };

// pulumi-bot joins a repeat within the cooldown to the first message, so a retry posts nothing new
// only if every retry lands inside it. Otherwise send once: a retry could post twice.
export function retryFor(message: SlackMessage): RetryOptions | undefined {
  const cooldownMs = (message.cooldownSeconds ?? defaultCooldownSeconds) * 1000;
  return cooldownMs > worstCaseMs(slackRetry) ? slackRetry : undefined;
}

if (import.meta.main) {
  await run(async () => {
    const message = messageFromInputs();
    await postToBot(core.getInput("url", { required: true }), await getBotToken(), "/slack/messages", message, {
      expect: 202,
      retry: retryFor(message),
    });
    core.info(`Queued for ${message.channel}`);
  });
}
