import { defaultRetry, type HttpDeps, sendWithRetry } from "./http.ts";

export interface GitHubClient {
  // Undefined when GitHub answers 404.
  get(path: string, accept?: string): Promise<string | undefined>;
  // The parsed answer to a request with a JSON body. Throws unless GitHub answers 2xx.
  send(method: string, path: string, body: unknown): Promise<unknown>;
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
        throw new Error(`GitHub answered ${response.status} for ${path}: ${response.body}`);
      }
      return response.body;
    },
    async send(method, path, body) {
      const response = await sendWithRetry(
        { method, url: base + path, headers: { ...headers("application/vnd.github+json"), "Content-Type": "application/json" }, body: JSON.stringify(body) },
        defaultRetry,
        deps,
      );
      if (response.status < 200 || response.status > 299) {
        throw new Error(`GitHub answered ${response.status} for ${method} ${path}: ${response.body}`);
      }
      return response.body === "" ? undefined : JSON.parse(response.body);
    },
  };
}
