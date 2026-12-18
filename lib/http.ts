import * as core from "@actions/core";
import { HttpClient, type HttpClientResponse } from "@actions/http-client";

export interface RetryOptions {
  attempts: number;
  delayMs: number;
  timeoutMs: number;
  maxRetryAfterMs: number;
}

export const defaultRetry: RetryOptions = { attempts: 5, delayMs: 2_000, timeoutMs: 30_000, maxRetryAfterMs: 30_000 };

function backoffMs(retry: RetryOptions, attempt: number): number {
  return retry.delayMs * 2 ** (attempt - 1);
}

// The longest sendWithRetry can take before giving up.
export function worstCaseMs(retry: RetryOptions): number {
  let total = retry.attempts * retry.timeoutMs;
  for (let attempt = 1; attempt < retry.attempts; attempt++) {
    total += Math.max(backoffMs(retry, attempt), retry.maxRetryAfterMs);
  }
  return total;
}

export interface HttpRequest {
  method: string;
  url: string;
  headers: Record<string, string>;
  body: string | null;
}

export interface HttpResponse {
  status: number;
  retryAfter: string | undefined;
  body: string;
}

export interface HttpDeps {
  // Should stop the request when signal aborts; sendWithRetry stops waiting for it either way.
  send: (request: HttpRequest, signal: AbortSignal) => Promise<HttpResponse>;
  sleep: (ms: number) => Promise<void>;
}

export const realHttp: HttpDeps = {
  send: async ({ method, url, headers, body }, signal) => {
    const client = new HttpClient("pulumi-engineering-system", [], { allowRetries: false });
    let response: HttpClientResponse | undefined;
    // readBody never settles if the body stalls or is cut off, so close the connection ourselves.
    const abort = () => {
      response?.message.destroy();
      client.dispose();
    };
    signal.addEventListener("abort", abort, { once: true });
    try {
      response = await client.request(method, url, body, headers);
      const retryAfter = response.message.headers["retry-after"];
      return { status: response.message.statusCode ?? 0, retryAfter, body: await response.readBody() };
    } finally {
      signal.removeEventListener("abort", abort);
      client.dispose();
    }
  },
  sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
};

function isTransient(status: number): boolean {
  return status === 408 || status === 429 || status >= 500;
}

// Seconds, as most servers send it; an HTTP date is rare enough to ignore.
function retryAfterMs(response: HttpResponse, retry: RetryOptions): number | undefined {
  const seconds = Number(response.retryAfter);
  return Number.isFinite(seconds) && seconds > 0 ? Math.min(seconds * 1000, retry.maxRetryAfterMs) : undefined;
}

function sendBefore(deps: HttpDeps, request: HttpRequest, timeoutMs: number): Promise<HttpResponse> {
  const signal = AbortSignal.timeout(timeoutMs);
  return new Promise((resolve, reject) => {
    const onAbort = () => reject(new Error(`no complete response within ${timeoutMs / 1000}s`));
    signal.addEventListener("abort", onAbort, { once: true });
    deps
      .send(request, signal)
      .then(resolve, reject)
      .finally(() => signal.removeEventListener("abort", onAbort));
  });
}

// Sends a request, retrying network errors, timeouts and transient statuses. Any other status is
// returned for the caller to judge. Retry only requests the server can safely receive twice.
export async function sendWithRetry(
  request: HttpRequest,
  retry: RetryOptions = defaultRetry,
  deps: HttpDeps = realHttp,
): Promise<HttpResponse> {
  const host = new URL(request.url).host;
  let lastError: unknown;
  for (let attempt = 1; attempt <= retry.attempts; attempt++) {
    let wait = backoffMs(retry, attempt);
    try {
      const response = await sendBefore(deps, request, retry.timeoutMs);
      if (!isTransient(response.status) || attempt === retry.attempts) {
        return response;
      }
      lastError = new Error(`status ${response.status}`);
      wait = retryAfterMs(response, retry) ?? wait;
    } catch (e) {
      lastError = e;
      if (attempt === retry.attempts) {
        break;
      }
    }
    core.warning(`Attempt ${attempt} of ${retry.attempts} to reach ${host} failed (${describe(lastError)}); retrying in ${wait / 1000}s.`);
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
