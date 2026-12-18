import { type Env, getInput, getRequiredInput, run } from "../../lib/actions.ts";
import { postToBot, tokenFromInputs } from "../../lib/bot.ts";
import { defaultRetry } from "../../lib/http.ts";

export interface SlackMessage {
  channel: string;
  text: string;
  ping?: "oncall" | { ops: string };
  key?: string;
  cooldownSeconds?: number;
}

export function messageFromInputs(env: Env): SlackMessage {
  const message: SlackMessage = {
    channel: getRequiredInput("channel", env),
    text: getRequiredInput("text", env, { trim: false }),
  };
  const ping = getInput("ping", env);
  if (ping !== "") {
    message.ping = ping === "oncall" ? "oncall" : { ops: ping };
  }
  const key = getInput("key", env);
  if (key !== "") {
    message.key = key;
  }
  const cooldown = getInput("cooldown-seconds", env);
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
    const message = messageFromInputs(process.env);
    const token = await tokenFromInputs();
    // pulumi-bot joins a repeat to the first message, so a retry posts nothing new; with no
    // cooldown there is no joining, and a retry could post twice.
    await postToBot(getRequiredInput("url"), token, "/slack/messages", message, {
      expect: 202,
      retry: message.cooldownSeconds === 0 ? undefined : defaultRetry,
    });
    console.log(`Queued for ${message.channel}`);
  });
}
