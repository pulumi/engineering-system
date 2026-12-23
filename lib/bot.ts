import * as core from "@actions/core";
import { defaultRetry, type HttpDeps, type RetryOptions, sendWithRetry } from "./http.ts";

const audience = "devops-bot";

// env is only consulted for the precheck; core.getIDToken reads process.env.
export async function getBotToken(env: Record<string, string | undefined> = process.env): Promise<string> {
  if (!env.ACTIONS_ID_TOKEN_REQUEST_URL) {
    throw new Error("GitHub offers this job no OIDC token: give it permissions: id-token: write");
  }
  return core.getIDToken(audience);
}

// pulumi-bot's answer when it isn't the status expected.
export class BotAnswer extends Error {
  readonly status: number;
  readonly body: unknown;
  readonly retryAfter?: string;

  constructor(status: number, body: unknown, retryAfter?: string) {
    super(`pulumi-bot answered ${status}: ${messageOf(body)}`);
    this.status = status;
    this.body = body;
    this.retryAfter = retryAfter;
  }
}

export interface PostOptions {
  expect: number;
  // Undefined sends once: only for requests pulumi-bot could act on twice.
  retry?: RetryOptions;
}

export async function postToBot(
  baseUrl: string,
  token: string,
  path: string,
  body: unknown,
  options: PostOptions,
  deps?: HttpDeps,
): Promise<unknown> {
  const url = new URL(baseUrl.replace(/\/+$/, "") + path);
  if (url.protocol !== "https:" && url.hostname !== "127.0.0.1" && url.hostname !== "localhost") {
    throw new Error(`pulumi-bot's address must use https, not ${url.protocol}`);
  }
  const response = await sendWithRetry(
    {
      method: "POST",
      url: url.toString(),
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify(body),
    },
    options.retry ?? { ...defaultRetry, attempts: 1 },
    deps,
  );
  const answer = parsed(response.body);
  if (response.status !== options.expect) {
    throw new BotAnswer(response.status, answer ?? response.body, response.retryAfter);
  }
  return answer;
}

function parsed(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

function messageOf(body: unknown): string {
  if (body && typeof body === "object" && "message" in body && typeof body.message === "string") {
    return body.message;
  }
  return typeof body === "string" ? body : JSON.stringify(body);
}
