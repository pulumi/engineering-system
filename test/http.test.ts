import assert from "node:assert/strict";
import { test } from "node:test";
import { fetchWithRetry, type RetryOptions } from "../lib/http.ts";
import { json, stubHttp } from "./stub.ts";

const retry: RetryOptions = { attempts: 3, delayMs: 100, timeoutMs: 1000 };
const url = "https://bot.example/x";

test("retries a transient status with growing waits", async () => {
  const http = stubHttp(json(503, {}), json(502, {}), json(200, { ok: true }));
  const response = await fetchWithRetry(url, {}, retry, http);
  assert.equal(response.status, 200);
  assert.deepEqual(http.sleeps, [100, 200]);
});

test("waits as long as Retry-After asks", async () => {
  const http = stubHttp(json(429, {}, { "retry-after": "7" }), json(200, {}));
  await fetchWithRetry(url, {}, retry, http);
  assert.deepEqual(http.sleeps, [7000]);
});

test("returns any other status without retrying", async () => {
  const http = stubHttp(json(403, { message: "no" }));
  assert.equal((await fetchWithRetry(url, {}, retry, http)).status, 403);
  assert.equal(http.calls.length, 1);
});

test("returns the last transient status once attempts run out", async () => {
  const http = stubHttp(json(500, {}), json(500, {}), json(500, {}));
  assert.equal((await fetchWithRetry(url, {}, retry, http)).status, 500);
  assert.equal(http.calls.length, 3);
});

test("retries network errors, then reports the last", async () => {
  const http = stubHttp(new Error("reset"), new Error("reset"), new TypeError("fetch failed", { cause: new Error("ECONNREFUSED") }));
  await assert.rejects(fetchWithRetry(url, {}, retry, http), /Could not reach bot\.example: fetch failed: ECONNREFUSED/);
  assert.equal(http.calls.length, 3);
});

test("one attempt means no retry", async () => {
  const http = stubHttp(new Error("reset"));
  await assert.rejects(fetchWithRetry(url, {}, { ...retry, attempts: 1 }, http), /reset/);
  assert.deepEqual(http.sleeps, []);
});
