import assert from "node:assert/strict";
import { test } from "node:test";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { realHttp, type RetryOptions, sendWithRetry, worstCaseMs } from "../lib/http.ts";
import { reply, stubHttp } from "./stub.ts";

const retry: RetryOptions = { attempts: 3, delayMs: 100, timeoutMs: 1000, maxRetryAfterMs: 10_000 };
const request = { method: "POST", url: "https://bot.example/x", headers: {}, body: "{}" };

test("retries a transient status with growing waits", async () => {
  const http = stubHttp(reply(503), reply(502), reply(200));
  assert.equal((await sendWithRetry(request, retry, http)).status, 200);
  assert.deepEqual(http.sleeps, [100, 200]);
});

test("waits as long as Retry-After asks", async () => {
  const http = stubHttp(reply(429, {}, "7"), reply(200));
  await sendWithRetry(request, retry, http);
  assert.deepEqual(http.sleeps, [7000]);
});

test("returns any other status without retrying", async () => {
  const http = stubHttp(reply(403));
  assert.equal((await sendWithRetry(request, retry, http)).status, 403);
  assert.equal(http.requests.length, 1);
});

test("returns the last transient status once attempts run out", async () => {
  const http = stubHttp(reply(500), reply(500), reply(500));
  assert.equal((await sendWithRetry(request, retry, http)).status, 500);
  assert.equal(http.requests.length, 3);
});

test("retries network errors, then reports the last", async () => {
  const http = stubHttp(new Error("reset"), new Error("reset"), new Error("connect failed", { cause: new Error("ECONNREFUSED") }));
  await assert.rejects(sendWithRetry(request, retry, http), /Could not reach bot\.example: connect failed: ECONNREFUSED/);
  assert.equal(http.requests.length, 3);
});

test("one attempt means no retry", async () => {
  const http = stubHttp(new Error("reset"));
  await assert.rejects(sendWithRetry(request, { ...retry, attempts: 1 }, http), /reset/);
  assert.deepEqual(http.sleeps, []);
});

test("caps the wait Retry-After asks for", async () => {
  const http = stubHttp(reply(429, {}, "86400"), reply(200));
  await sendWithRetry(request, retry, http);
  assert.deepEqual(http.sleeps, [10_000]);
});

test("worstCaseMs counts every timeout and the longest possible waits", () => {
  assert.equal(worstCaseMs({ attempts: 3, delayMs: 100, timeoutMs: 1000, maxRetryAfterMs: 150 }), 3000 + 150 + 200);
});

// A server whose first answer is a 503 header and part of a body, then nothing more; the second is whole.
async function truncatingServer(ending: "stall" | "reset"): Promise<{ url: string; requests: () => number; close: () => void }> {
  let requests = 0;
  const server = createServer((_req, res) => {
    requests++;
    if (requests > 1) {
      res.writeHead(202).end("{}");
      return;
    }
    res.writeHead(503, { "content-length": "100" });
    res.write('{"mess');
    if (ending === "reset") {
      setTimeout(() => res.socket?.destroy(), 20);
    }
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  return {
    url: `http://127.0.0.1:${port}/x`,
    requests: () => requests,
    close: () => {
      server.closeAllConnections();
      server.close();
    },
  };
}

for (const ending of ["stall", "reset"] as const) {
  test(`retries a response whose body ${ending === "stall" ? "stalls" : "is cut off"}`, async () => {
    const server = await truncatingServer(ending);
    try {
      const fast = { attempts: 2, delayMs: 10, timeoutMs: 300, maxRetryAfterMs: 10 };
      const response = await sendWithRetry({ ...request, url: server.url }, fast, realHttp);
      assert.equal(response.status, 202);
      assert.equal(server.requests(), 2);
    } finally {
      server.close();
    }
  });
}
