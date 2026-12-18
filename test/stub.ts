import type { HttpDeps } from "../lib/http.ts";

export interface Call {
  url: string;
  init: RequestInit;
}

// Answers each request with the next of the given responses; an Error is thrown as a network failure.
export function stubHttp(...answers: (Response | Error)[]): HttpDeps & { calls: Call[]; sleeps: number[] } {
  const calls: Call[] = [];
  const sleeps: number[] = [];
  return {
    calls,
    sleeps,
    fetch: async (input, init) => {
      calls.push({ url: String(input), init: init ?? {} });
      const answer = answers.shift();
      if (answer === undefined) {
        throw new Error("stubHttp ran out of answers");
      }
      if (answer instanceof Error) {
        throw answer;
      }
      return answer;
    },
    sleep: async (ms) => {
      sleeps.push(ms);
    },
  };
}

export function json(status: number, body: unknown, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", ...headers } });
}
