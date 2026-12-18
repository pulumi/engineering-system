import { defaultRetry, type HttpDeps, sendWithRetry } from "./http.ts";

export interface GitHubClient {
  // Undefined when GitHub answers 404.
  get(path: string, accept?: string): Promise<string | undefined>;
}

export function gitHubClient(token: string, apiUrl = process.env.GITHUB_API_URL ?? "https://api.github.com", deps?: HttpDeps): GitHubClient {
  const base = apiUrl.replace(/\/+$/, "");
  return {
    async get(path, accept = "application/vnd.github+json") {
      const response = await sendWithRetry(
        { method: "GET", url: base + path, headers: { Authorization: `Bearer ${token}`, Accept: accept }, body: null },
        defaultRetry,
        deps,
      );
      if (response.status === 404) {
        return undefined;
      }
      if (response.status !== 200) {
        throw new Error(`GitHub answered ${response.status} for ${path}: ${response.body}`);
      }
      return response.body;
    },
  };
}
