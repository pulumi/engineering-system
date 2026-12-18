import type { HttpDeps, Request, Response } from "../lib/http.ts";

// Answers each request with the next of the given responses; an Error is thrown as a network failure.
export function stubHttp(...answers: (Response | Error)[]): HttpDeps & { requests: Request[]; sleeps: number[] } {
  const requests: Request[] = [];
  const sleeps: number[] = [];
  return {
    requests,
    sleeps,
    send: async (request) => {
      requests.push(request);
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

export function reply(status: number, body: unknown = {}, retryAfter?: string): Response {
  return { status, retryAfter, body: JSON.stringify(body) };
}
