import * as core from "@actions/core";
import { getBotToken, postToBot } from "../../lib/bot.ts";
import { defaultRetry } from "../../lib/http.ts";
import { type GetInput, run } from "../../lib/run.ts";

export interface SlackMessage {
  channel: string;
  text: string;
  ping?: "oncall" | { ops: string };
  key?: string;
  cooldownSeconds?: number;
}

export function messageFromInputs(getInput: GetInput = core.getInput): SlackMessage {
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

if (import.meta.main) {
  await run(async () => {
    const message = messageFromInputs();
    // pulumi-bot joins a repeat to the first message, so a retry posts nothing new; with no
    // cooldown there is no joining, and a retry could post twice.
    await postToBot(core.getInput("url", { required: true }), await getBotToken(), "/slack/messages", message, {
      expect: 202,
      retry: message.cooldownSeconds === 0 ? undefined : defaultRetry,
    });
    core.info(`Queued for ${message.channel}`);
  });
}
