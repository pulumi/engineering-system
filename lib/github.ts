import { defaultRetry, type HttpDeps, sendWithRetry } from "./http.ts";

export class GitHubError extends Error {
  readonly status: number;
  readonly body: string;

  constructor(status: number, target: string, body: string) {
    super(`GitHub answered ${status} for ${target}: ${body}`);
    this.status = status;
    this.body = body;
  }
}

export interface GitHubClient {
  // Undefined when GitHub answers 404.
  get(path: string, accept?: string): Promise<string | undefined>;
  // The parsed answer to a request with an optional JSON body. Throws unless GitHub answers 2xx.
  send(method: string, path: string, body?: unknown): Promise<unknown>;
}

export function gitHubClient(token: string, apiUrl = process.env.GITHUB_API_URL ?? "https://api.github.com", deps?: HttpDeps): GitHubClient {
  const base = apiUrl.replace(/\/+$/, "");
  const headers = (accept: string) => ({ Authorization: `Bearer ${token}`, Accept: accept });
  return {
    async get(path, accept = "application/vnd.github+json") {
      const response = await sendWithRetry({ method: "GET", url: base + path, headers: headers(accept), body: null }, defaultRetry, deps);
      if (response.status === 404) {
        return undefined;
      }
      if (response.status !== 200) {
        throw new GitHubError(response.status, path, response.body);
      }
      return response.body;
    },
    async send(method, path, body) {
      const hasBody = body !== undefined;
      const requestHeaders = hasBody
        ? { ...headers("application/vnd.github+json"), "Content-Type": "application/json" }
        : headers("application/vnd.github+json");
      const response = await sendWithRetry(
        { method, url: base + path, headers: requestHeaders, body: hasBody ? JSON.stringify(body) : null },
        defaultRetry,
        deps,
      );
      if (response.status < 200 || response.status > 299) {
        throw new GitHubError(response.status, `${method} ${path}`, response.body);
      }
      return response.body === "" ? undefined : JSON.parse(response.body);
    },
  };
}
