import { type Env, getInput, setSecret } from "./actions.ts";
import { defaultRetry, fetchWithRetry, type HttpDeps, type RetryOptions } from "./http.ts";

export const defaultBotUrl = "https://devops-bot.corptron9000.pulumi.com";
const audience = "devops-bot";

// Gets a GitHub OIDC token for pulumi-bot, which identifies the workflow run to it.
export async function getBotToken(env: Env = process.env, deps?: HttpDeps): Promise<string> {
  const requestUrl = env.ACTIONS_ID_TOKEN_REQUEST_URL;
  const requestToken = env.ACTIONS_ID_TOKEN_REQUEST_TOKEN;
  if (!requestUrl || !requestToken) {
    throw new Error("GitHub offers this job no OIDC token: give it permissions: id-token: write");
  }
  const url = new URL(requestUrl);
  url.searchParams.set("audience", audience);
  const response = await fetchWithRetry(
    url.toString(),
    { headers: { Authorization: `Bearer ${requestToken}` } },
    defaultRetry,
    deps,
  );
  if (!response.ok) {
    throw new Error(`GitHub refused an OIDC token (${response.status}): ${await response.text()}`);
  }
  const { value } = (await response.json()) as { value?: unknown };
  if (typeof value !== "string" || value === "") {
    throw new Error("GitHub's OIDC response had no token.");
  }
  setSecret(value);
  return value;
}

// The token input when the caller passed one, from the bot-auth action; otherwise a new one.
export async function tokenFromInputs(env: Env = process.env, deps?: HttpDeps): Promise<string> {
  const token = getInput("token", env);
  if (token !== "") {
    setSecret(token);
    return token;
  }
  return getBotToken(env, deps);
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
  const response = await fetchWithRetry(
    url.toString(),
    {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify(body),
    },
    options.retry ?? { ...defaultRetry, attempts: 1 },
    deps,
  );
  const text = await response.text();
  if (response.status !== options.expect) {
    throw new Error(`pulumi-bot answered ${response.status}: ${messageOf(text)}`);
  }
  return text === "" ? undefined : JSON.parse(text);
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
