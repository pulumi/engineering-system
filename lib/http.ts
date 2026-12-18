import { HttpClient } from "@actions/http-client";

export interface RetryOptions {
  // Total attempts, the first included.
  attempts: number;
  // The wait before the second attempt; each later wait doubles it.
  delayMs: number;
  // How long one attempt may wait on the socket before it is abandoned.
  timeoutMs: number;
}

export const defaultRetry: RetryOptions = { attempts: 5, delayMs: 2_000, timeoutMs: 30_000 };

export interface Request {
  method: string;
  url: string;
  headers: Record<string, string>;
  body: string | null;
}

export interface Response {
  status: number;
  retryAfter: string | undefined;
  body: string;
}

export interface HttpDeps {
  send: (request: Request, timeoutMs: number) => Promise<Response>;
  sleep: (ms: number) => Promise<void>;
}

// HttpClient rather than fetch, for the runner's proxy settings (HTTPS_PROXY, NO_PROXY), which fetch ignores.
const realDeps: HttpDeps = {
  send: async ({ method, url, headers, body }, timeoutMs) => {
    const client = new HttpClient("pulumi-engineering-system", [], { allowRetries: false, socketTimeout: timeoutMs });
    try {
      const response = await client.request(method, url, body, headers);
      const retryAfter = response.message.headers["retry-after"];
      return { status: response.message.statusCode ?? 0, retryAfter, body: await response.readBody() };
    } finally {
      client.dispose();
    }
  },
  sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
};

function isTransient(status: number): boolean {
  return status === 408 || status === 429 || status >= 500;
}

// Seconds, as most servers send it; an HTTP date is rare enough to ignore.
function retryAfterMs(response: Response): number | undefined {
  const seconds = Number(response.retryAfter);
  return Number.isFinite(seconds) && seconds > 0 ? seconds * 1000 : undefined;
}

// Sends a request, retrying network errors, timeouts and transient statuses. Any other status is
// returned for the caller to judge. Retry only requests the server can safely receive twice.
export async function sendWithRetry(
  request: Request,
  retry: RetryOptions = defaultRetry,
  deps: HttpDeps = realDeps,
): Promise<Response> {
  const host = new URL(request.url).host;
  let lastError: unknown;
  for (let attempt = 1; attempt <= retry.attempts; attempt++) {
    let wait = retry.delayMs * 2 ** (attempt - 1);
    try {
      const response = await deps.send(request, retry.timeoutMs);
      if (!isTransient(response.status) || attempt === retry.attempts) {
        return response;
      }
      lastError = new Error(`status ${response.status}`);
      wait = retryAfterMs(response) ?? wait;
    } catch (e) {
      lastError = e;
      if (attempt === retry.attempts) {
        break;
      }
    }
    console.log(`Attempt ${attempt} of ${retry.attempts} to reach ${host} failed (${describe(lastError)}); retrying in ${wait / 1000}s.`);
    await deps.sleep(wait);
  }
  throw new Error(`Could not reach ${host}: ${describe(lastError)}`);
}

function describe(e: unknown): string {
  if (e instanceof Error) {
    return e.cause instanceof Error ? `${e.message}: ${e.cause.message}` : e.message;
  }
  return String(e);
}
