import type { HttpDeps, HttpRequest, HttpResponse } from "../lib/http.ts";

export function stubHttp(...answers: (HttpResponse | Error)[]): HttpDeps & { requests: HttpRequest[]; sleeps: number[] } {
  const requests: HttpRequest[] = [];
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

export function reply(status: number, body: unknown = {}, retryAfter?: string): HttpResponse {
  return { status, retryAfter, body: JSON.stringify(body) };
}
