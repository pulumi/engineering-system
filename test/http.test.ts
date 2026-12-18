import assert from "node:assert/strict";
import { test } from "node:test";
import { type RetryOptions, sendWithRetry } from "../lib/http.ts";
import { reply, stubHttp } from "./stub.ts";

const retry: RetryOptions = { attempts: 3, delayMs: 100, timeoutMs: 1000 };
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
