export interface RetryOptions {
  // Total attempts, the first included.
  attempts: number;
  // The wait before the second attempt; each later wait doubles it.
  delayMs: number;
  // How long one attempt may take before it is abandoned.
  timeoutMs: number;
}

export const defaultRetry: RetryOptions = { attempts: 5, delayMs: 2_000, timeoutMs: 30_000 };

export interface HttpDeps {
  fetch: typeof fetch;
  sleep: (ms: number) => Promise<void>;
}

const realDeps: HttpDeps = {
  fetch: (...args) => fetch(...args),
  sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
};

function isTransient(status: number): boolean {
  return status === 408 || status === 429 || status >= 500;
}

// Seconds, as GitHub and most proxies send it; an HTTP date is rare enough to ignore.
function retryAfterMs(response: Response): number | undefined {
  const seconds = Number(response.headers.get("retry-after"));
  return Number.isFinite(seconds) && seconds > 0 ? seconds * 1000 : undefined;
}

// Sends a request, retrying network errors, timeouts and transient statuses. Any other status is
// returned for the caller to judge. Retry only requests the server can safely receive twice.
export async function fetchWithRetry(
  url: string,
  init: RequestInit,
  retry: RetryOptions = defaultRetry,
  deps: HttpDeps = realDeps,
): Promise<Response> {
  let lastError: unknown;
  for (let attempt = 1; attempt <= retry.attempts; attempt++) {
    let wait = retry.delayMs * 2 ** (attempt - 1);
    try {
      const response = await deps.fetch(url, { ...init, signal: AbortSignal.timeout(retry.timeoutMs) });
      if (!isTransient(response.status) || attempt === retry.attempts) {
        return response;
      }
      lastError = new Error(`${response.status} ${response.statusText}`);
      wait = retryAfterMs(response) ?? wait;
      await response.body?.cancel();
    } catch (e) {
      lastError = e;
      if (attempt === retry.attempts) {
        break;
      }
    }
    console.log(`Attempt ${attempt} of ${retry.attempts} to reach ${new URL(url).host} failed (${describe(lastError)}); retrying in ${wait / 1000}s.`);
    await deps.sleep(wait);
  }
  throw new Error(`Could not reach ${new URL(url).host}: ${describe(lastError)}`);
}

function describe(e: unknown): string {
  if (e instanceof Error) {
    return e.cause instanceof Error ? `${e.message}: ${e.cause.message}` : e.message;
  }
  return String(e);
}
