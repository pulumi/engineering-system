import * as core from "@actions/core";
import { defaultRetry, type HttpDeps, type RetryOptions, sendWithRetry } from "./http.ts";

export const audience = "devops-bot";

// A GitHub OIDC token for pulumi-bot, which identifies the workflow run to it. Masked in logs.
export async function getBotToken(env: Record<string, string | undefined> = process.env): Promise<string> {
  if (!env.ACTIONS_ID_TOKEN_REQUEST_URL) {
    throw new Error("GitHub offers this job no OIDC token: give it permissions: id-token: write");
  }
  return core.getIDToken(audience);
}

export interface PostOptions {
  // The status that means success; any other fails.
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
  if (response.status !== options.expect) {
    throw new Error(`pulumi-bot answered ${response.status}: ${messageOf(response.body)}`);
  }
  return response.body === "" ? undefined : JSON.parse(response.body);
}

function messageOf(text: string): string {
  try {
    const parsed: unknown = JSON.parse(text);
    if (parsed && typeof parsed === "object" && "message" in parsed && typeof parsed.message === "string") {
      return parsed.message;
    }
  } catch {
    // Not JSON: show it as it came.
  }
  return text;
}
